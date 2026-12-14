import type {
  ISessionKeySyncChannel,
  ISessionKeySyncDeps,
  ISessionKeySyncOptions,
} from './session-key-sync.types'

export type {
  ISessionKeySync,
  ISessionKeySyncChannel,
  ISessionKeySyncChannelFactory,
  ISessionKeySyncDeps,
  ISessionKeySyncOptions,
} from './session-key-sync.types'

/**
 * 同源多标签页的 sessionKey 同步。
 *
 * AT 只存内存后，新标签页没有 AT 也没有 sessionStorage 的 sessionKey；直接刷新只能拿回 AT，
 * 会进入「有 AT、签名请求 40112」的半可用态。正确路径是先向已打开标签页请求 sessionKey，
 * 要不到就回登录页。只传 sessionKey，不传 AT；request 广播允许任一标签页应答。
 */

const DEFAULT_CHANNEL_NAME = 'walnut-admin:session-key'
const DEFAULT_REQUEST_TIMEOUT_MS = 300

interface PublishMessage {
  type: 'session-key:publish'
  sessionKey: string
}

interface RequestMessage {
  type: 'session-key:request'
  requestId: string
}

interface ResponseMessage {
  type: 'session-key:response'
  requestId: string
  sessionKey: string
}

interface SignoutMessage {
  type: 'session-key:signout'
}

type SessionKeyMessage = PublishMessage | RequestMessage | ResponseMessage | SignoutMessage

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function readMessage(value: unknown): SessionKeyMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null

  if (value.type === 'session-key:publish' && typeof value.sessionKey === 'string') {
    return { type: value.type, sessionKey: value.sessionKey }
  }

  if (value.type === 'session-key:request' && typeof value.requestId === 'string') {
    return { type: value.type, requestId: value.requestId }
  }

  if (
    value.type === 'session-key:response' &&
    typeof value.requestId === 'string' &&
    typeof value.sessionKey === 'string'
  ) {
    return { type: value.type, requestId: value.requestId, sessionKey: value.sessionKey }
  }

  if (value.type === 'session-key:signout') {
    return { type: value.type }
  }

  return null
}

function defaultChannelFactory(name: string): ISessionKeySyncChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null

  try {
    return new BroadcastChannel(name) as unknown as ISessionKeySyncChannel
  } catch {
    // 某些隐私模式 / 被策略禁用：退化为「没有其它标签页」，恢复流程回登录页。
    return null
  }
}

function createRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function createSessionKeySync(
  deps: ISessionKeySyncDeps,
  options: ISessionKeySyncOptions = {},
) {
  const channelName = options.channelName ?? DEFAULT_CHANNEL_NAME
  const channelFactory = options.channelFactory ?? defaultChannelFactory
  const channel = channelFactory(channelName)

  const pending = new Map<string, (sessionKey: string | null) => void>()

  function onMessage(event: { data: unknown }): void {
    const message = readMessage(event.data)
    if (message === null) return

    if (message.type === 'session-key:publish') {
      if (message.sessionKey !== '') deps.applySessionKey(message.sessionKey)
      return
    }

    if (message.type === 'session-key:request') {
      const current = deps.getSessionKey()
      if (current === '') return

      channel?.postMessage({
        type: 'session-key:response',
        requestId: message.requestId,
        sessionKey: current,
      } satisfies ResponseMessage)
      return
    }

    if (message.type === 'session-key:response') {
      const resolve = pending.get(message.requestId)
      if (resolve === undefined) return

      pending.delete(message.requestId)
      // 请求方拿到就立刻落进 store + sessionStorage：恢复守卫即使随后刷新失败，
      // 下一次同标签页刷新也还有 key 可请求（不会退化成 40112 半可用态）。
      if (message.sessionKey !== '') deps.applySessionKey(message.sessionKey)
      resolve(message.sessionKey)
      return
    }

    // 登出广播：只清本地态，调用方（user-auth 的 SignoutFromPeer）不得再广播回去。
    deps.onSignedOut()
  }

  channel?.addEventListener('message', onMessage)

  function publishSessionKey(sessionKey: string): void {
    if (sessionKey === '') return
    channel?.postMessage({ type: 'session-key:publish', sessionKey } satisfies PublishMessage)
  }

  function publishSignout(): void {
    channel?.postMessage({ type: 'session-key:signout' } satisfies SignoutMessage)
  }

  function requestSessionKey(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<string | null> {
    const current = deps.getSessionKey()
    if (current !== '') return Promise.resolve(current)
    if (channel === null) return Promise.resolve(null)

    return new Promise<string | null>((resolve) => {
      const requestId = createRequestId()

      const timer = setTimeout(() => {
        pending.delete(requestId)
        resolve(null)
      }, timeoutMs)

      pending.set(requestId, (sessionKey) => {
        clearTimeout(timer)
        resolve(sessionKey)
      })

      channel.postMessage({ type: 'session-key:request', requestId } satisfies RequestMessage)
    })
  }

  function dispose(): void {
    channel?.removeEventListener('message', onMessage)
    channel?.close()

    for (const resolve of pending.values()) resolve(null)
    pending.clear()
  }

  return { publishSessionKey, publishSignout, requestSessionKey, dispose }
}

let activeSync: ReturnType<typeof createSessionKeySync> | null = null

/**
 * 由启动序列调用一次（store hydrate 之后、router 之前）。重复调用会先关闭旧 channel，
 * 便于 HMR / 测试。
 */
export function initSessionKeySync(
  deps: ISessionKeySyncDeps,
  options: ISessionKeySyncOptions = {},
): ReturnType<typeof createSessionKeySync> {
  activeSync?.dispose()
  activeSync = createSessionKeySync(deps, options)
  return activeSync
}

export function publishSessionKey(sessionKey: string): void {
  activeSync?.publishSessionKey(sessionKey)
}

export function publishSignout(): void {
  activeSync?.publishSignout()
}

export function requestSessionKey(timeoutMs?: number): Promise<string | null> {
  return activeSync?.requestSessionKey(timeoutMs) ?? Promise.resolve(null)
}

export function disposeSessionKeySync(): void {
  activeSync?.dispose()
  activeSync = null
}
