import type { ErrorKind, RetryKind } from './types'

export interface BusinessRequestErrorInput {
  code: number
  /** 服务端原始 `msg`（wire） */
  msg?: string
  /** 覆盖 `Error.message`（admin 旧流程信号 / 固定文案）；缺省 `[code] msg` 或 `Unknown error`。 */
  message?: string
  meta?: Record<string, unknown>
  requestId?: string
  status?: number
  kind?: ErrorKind
  method?: string
  path?: string
  retryExhausted?: RetryKind
  /** 该错误是否已经由业务层结束过会话（避免 handleRefreshFailure 二次 endSession）。 */
  sessionEnded?: boolean
  cause?: unknown
}

/**
 * 业务请求层唯一错误形状：兼容 admin `IAppResponseError` 的 `code / msg / meta` 字段，
 * 额外带 `kind / requestId / status / method / path / retryExhausted` 供流程判断与遥测。
 *
 * `message` 默认 `[code] msg`（与 admin 旧兜底一致）；`40114/40115/40118` 等流程信号由
 * 端 override 的 `message` 保持旧字符串（`MFA Required` 等），`main.ts` / `user-auth.ts` 的
 * 字符串兼容面因此不断。
 */
export class BusinessRequestError extends Error {
  readonly code: number
  readonly msg: string
  readonly meta?: Record<string, unknown>
  readonly requestId?: string
  readonly status?: number
  readonly kind: ErrorKind
  readonly method?: string
  readonly path?: string
  readonly retryExhausted?: RetryKind
  readonly sessionEnded?: boolean

  constructor(input: BusinessRequestErrorInput) {
    const msg = input.msg ?? ''
    const message =
      input.message ??
      (input.code > 0 ? `[${input.code}] ${msg || 'Unknown error'}` : msg || 'Unknown error')
    super(message, input.cause === undefined ? undefined : { cause: input.cause })
    this.name = 'BusinessRequestError'
    this.code = input.code
    this.msg = msg
    if (input.meta !== undefined) this.meta = input.meta
    if (input.requestId !== undefined) this.requestId = input.requestId
    if (input.status !== undefined) this.status = input.status
    this.kind = input.kind ?? 'business'
    if (input.method !== undefined) this.method = input.method
    if (input.path !== undefined) this.path = input.path
    if (input.retryExhausted !== undefined) this.retryExhausted = input.retryExhausted
    if (input.sessionEnded !== undefined) this.sessionEnded = input.sessionEnded
  }
}

/** 以现有错误为底重建一个新错误（用于标注 sessionEnded / 覆盖 kind / message / retryExhausted）。 */
export function patchBusinessError(
  error: BusinessRequestError,
  patch: Partial<
    Pick<
      BusinessRequestErrorInput,
      'kind' | 'message' | 'retryExhausted' | 'sessionEnded' | 'method' | 'path' | 'status'
    >
  >,
): BusinessRequestError {
  return new BusinessRequestError({
    code: error.code,
    msg: error.msg,
    // 保留上一次 patch 的 message（否则二次 patch 会被 `[code] msg` 兜底覆盖）。
    message: error.message,
    ...(error.meta === undefined ? {} : { meta: error.meta }),
    ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
    ...(error.status === undefined ? {} : { status: error.status }),
    kind: error.kind,
    ...(error.method === undefined ? {} : { method: error.method }),
    ...(error.path === undefined ? {} : { path: error.path }),
    ...(error.retryExhausted === undefined ? {} : { retryExhausted: error.retryExhausted }),
    ...(error.sessionEnded === undefined ? {} : { sessionEnded: error.sessionEnded }),
    cause: error,
    ...patch,
  })
}

export function isBusinessRequestError(value: unknown): value is BusinessRequestError {
  if (value instanceof BusinessRequestError) return true
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { name?: unknown; code?: unknown; kind?: unknown }
  return (
    candidate.name === 'BusinessRequestError' &&
    typeof candidate.code === 'number' &&
    typeof candidate.kind === 'string'
  )
}

/** cancel/abort 不是错误：不重试、不通知、不清态、不遥测 error。兼容 axios CanceledError。 */
export function isCanceledError(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as {
    name?: unknown
    code?: unknown
    __CANCEL__?: unknown
  }
  return (
    candidate.name === 'CanceledError' ||
    candidate.name === 'AbortError' ||
    candidate.code === 'ERR_CANCELED' ||
    candidate.__CANCEL__ === true
  )
}
