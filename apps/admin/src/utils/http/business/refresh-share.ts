import type { AuthSessionRecord, RefreshSharePort } from '@walnut/auth-sdk'

/**
 * admin 多标签刷新结果共享（A7 去重）：同源 `BroadcastChannel`，纯内存、不落盘 AT。
 * 背景：admin 的 AT 只在各标签页内存、RT 在同源 cookie；`navigator.locks` 只串行，
 * 等待锁的第二标签页仍会二次 `/auth/refresh`。这里共享同一会话刚刷新的记录，SDK 在锁内校验。
 * 安全边界：仅同源可达；不写 localStorage / sessionStorage / cookie；消息只接收四字段会话记录。
 */

/** 仅保留会话记录四字段，拒绝多余 / 非字符串字段。 */
function readRecord(value: unknown): AuthSessionRecord | null {
  if (value === null || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (
    typeof candidate.accessToken !== 'string' ||
    typeof candidate.refreshToken !== 'string' ||
    typeof candidate.sessionKey !== 'string' ||
    typeof candidate.userName !== 'string'
  ) {
    return null
  }
  return {
    accessToken: candidate.accessToken,
    refreshToken: candidate.refreshToken,
    sessionKey: candidate.sessionKey,
    userName: candidate.userName,
  }
}

export interface RefreshShareChannel {
  postMessage: (message: unknown) => void
  addEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  removeEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
  close: () => void
}

export type AdminRefreshShareChannelFactory = (name: string) => RefreshShareChannel | null

export interface AdminRefreshShareOptions {
  channelName?: string
  channelFactory?: AdminRefreshShareChannelFactory
  /** 读取共享结果时向其它标签页询问的等待上限（缺省 250ms）。 */
  queryTimeoutMs?: number
}

export interface AdminRefreshShare extends RefreshSharePort {
  peek: () => AuthSessionRecord | null
  clear: () => void
  dispose: () => void
}

const DEFAULT_CHANNEL_NAME = 'walnut-admin:refresh-share'
const DEFAULT_QUERY_TIMEOUT_MS = 250

function defaultChannelFactory(name: string): RefreshShareChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    return new BroadcastChannel(name) as unknown as RefreshShareChannel
  } catch {
    // 隐私模式 / 被策略禁用：退化为不去重（锁仍串行、40102-rotate 宽限仍在）。
    return null
  }
}

function createRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function createAdminRefreshShare(options: AdminRefreshShareOptions = {}): AdminRefreshShare {
  const channelName = options.channelName ?? DEFAULT_CHANNEL_NAME
  const channelFactory = options.channelFactory ?? defaultChannelFactory
  const queryTimeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS
  const channel = channelFactory(channelName)

  let latest: AuthSessionRecord | null = null
  const pending = new Map<string, (record: AuthSessionRecord | null) => void>()

  function onMessage(event: { data: unknown }): void {
    const message = event.data
    if (message === null || typeof message !== 'object') return
    const data = message as Record<string, unknown>

    if (data.type === 'refresh-share:committed') {
      const record = readRecord(data.record)
      if (record !== null) latest = record
      return
    }

    if (data.type === 'refresh-share:clear') {
      latest = null
      return
    }

    if (data.type === 'refresh-share:query' && typeof data.requestId === 'string') {
      if (latest !== null) {
        channel?.postMessage({
          type: 'refresh-share:reply',
          requestId: data.requestId,
          record: latest,
        })
      }
      return
    }

    if (
      data.type === 'refresh-share:reply' &&
      typeof data.requestId === 'string' &&
      typeof data.record === 'object'
    ) {
      const resolve = pending.get(data.requestId)
      const record = readRecord(data.record)
      if (resolve === undefined || record === null) return
      pending.delete(data.requestId)
      resolve(record)
    }
  }

  channel?.addEventListener('message', onMessage)

  function publish(record: AuthSessionRecord): void {
    const safe = readRecord(record)
    if (safe === null) return
    latest = safe
    channel?.postMessage({ type: 'refresh-share:committed', record: safe })
  }

  function clear(): void {
    latest = null
    channel?.postMessage({ type: 'refresh-share:clear' })
  }

  function readLatest(): Promise<AuthSessionRecord | null> {
    if (latest !== null) return Promise.resolve(latest)
    if (channel === null) return Promise.resolve(null)

    return new Promise<AuthSessionRecord | null>((resolve) => {
      const requestId = createRequestId()
      const timer = setTimeout(() => {
        pending.delete(requestId)
        resolve(null)
      }, queryTimeoutMs)

      pending.set(requestId, (record) => {
        clearTimeout(timer)
        resolve(record)
      })

      channel.postMessage({ type: 'refresh-share:query', requestId })
    })
  }

  function dispose(): void {
    channel?.removeEventListener('message', onMessage)
    channel?.close()
    for (const resolve of pending.values()) resolve(null)
    pending.clear()
  }

  return { peek: () => latest, readLatest, publish, clear, dispose }
}
