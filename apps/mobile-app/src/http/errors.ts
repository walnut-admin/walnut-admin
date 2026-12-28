import type { ErrorKind, RetryKind } from '@walnut/request/types'
import { BusinessRequestError } from '@walnut/request/errors'

/**
 * mobile-app 的 HTTP 错误形状。
 *
 * `@walnut/request` 内部统一抛 `BusinessRequestError`；mobile 既有 API 模块与页面按
 * `FetchHttpError` + 数字 `code` 分流，因此适配器出口把业务层错误归一为本类
 * （仍是 `BusinessRequestError` 子类，保留 `kind / meta / requestId / status` 等流程字段），
 * 旧的 `new FetchHttpError(code, message)` 构造形态不变。
 */
export interface FetchHttpErrorDetails {
  msg?: string
  kind?: ErrorKind
  meta?: Record<string, unknown>
  requestId?: string
  status?: number
  method?: string
  path?: string
  retryExhausted?: RetryKind
  sessionEnded?: boolean
  cause?: unknown
}

export class FetchHttpError extends BusinessRequestError {
  constructor(code: number, message: string, details: FetchHttpErrorDetails = {}) {
    super({
      code,
      msg: details.msg ?? message,
      message,
      ...(details.kind === undefined ? {} : { kind: details.kind }),
      ...(details.meta === undefined ? {} : { meta: details.meta }),
      ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
      ...(details.status === undefined ? {} : { status: details.status }),
      ...(details.method === undefined ? {} : { method: details.method }),
      ...(details.path === undefined ? {} : { path: details.path }),
      ...(details.retryExhausted === undefined ? {} : { retryExhausted: details.retryExhausted }),
      ...(details.sessionEnded === undefined ? {} : { sessionEnded: details.sessionEnded }),
      ...(details.cause === undefined ? {} : { cause: details.cause }),
    })
    this.name = 'FetchHttpError'
  }
}

/**
 * 适配器出口归一：业务层错误 → `FetchHttpError`；prepare 阶段包装的端侧原始错误
 * （载体/登录态准入拒绝 / 端口自定义错误）还原为原错误类型。
 */
export function toMobileRequestError(error: unknown): unknown {
  if (error instanceof FetchHttpError) return error

  if (error instanceof BusinessRequestError) {
    if (error.kind === 'prepare' && error.cause !== undefined) {
      const cause = error.cause
      if (cause instanceof FetchHttpError) return cause
      if (cause instanceof Error && !(cause instanceof BusinessRequestError)) return cause
    }
    return new FetchHttpError(error.code, error.msg || error.message, {
      kind: error.kind,
      ...(error.meta === undefined ? {} : { meta: error.meta }),
      ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
      ...(error.status === undefined ? {} : { status: error.status }),
      ...(error.method === undefined ? {} : { method: error.method }),
      ...(error.path === undefined ? {} : { path: error.path }),
      ...(error.retryExhausted === undefined ? {} : { retryExhausted: error.retryExhausted }),
      ...(error.sessionEnded === undefined ? {} : { sessionEnded: error.sessionEnded }),
      ...(error.cause === undefined ? {} : { cause: error.cause }),
    })
  }

  return error
}
