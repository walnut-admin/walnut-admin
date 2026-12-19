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
 * 服务端还没有该端的 native sign 通道（`/security/sign/miniapp/key` → 40122）。
 * 会话本身有效，**不能**按 40122 清态；上层展示「签名通道未就绪」即可。
 * 同时是 `BusinessRequestError`（kind=capability），在 40112 re-key 重试路径里
 * 能被业务层识别并原样透传。
 */
export class SignChannelUnavailableError extends BusinessRequestError {
  constructor(code: number, message: string) {
    super({ code, msg: message, message, kind: 'capability' })
    this.name = 'SignChannelUnavailableError'
  }
}

/**
 * 适配器出口归一：业务层错误 → `FetchHttpError`；prepare 阶段包装的端侧原始错误
 * （realm 拒绝 / signKey 通道不可用 / signKey 传输错）还原为原错误类型。
 */
export function toMobileRequestError(error: unknown): unknown {
  if (error instanceof FetchHttpError || error instanceof SignChannelUnavailableError) return error

  if (error instanceof BusinessRequestError) {
    if (error.kind === 'prepare' && error.cause !== undefined) {
      const cause = error.cause
      if (cause instanceof FetchHttpError || cause instanceof SignChannelUnavailableError) {
        return cause
      }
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
