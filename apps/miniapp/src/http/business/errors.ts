import type { BusinessRequestError } from '@walnut/request/errors'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { isBusinessRequestError } from '@walnut/request/errors'
import { MiniAppHttpError, MiniAppSignChannelUnavailableError } from '@/http/http-client'

/** 错误对象上的数字业务码（MiniAppHttpError / BusinessRequestError / 旧 mock）。 */
export function readErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined
}

/**
 * 40122（含 signKey 签发被拒的包装错误）：能力拒绝，不是会话终态。
 * 与旧 axios-client 的 `isClientNotAllowedError` 同口径。
 */
export function isClientNotAllowedError(error: unknown): boolean {
  if (error instanceof MiniAppSignChannelUnavailableError) {
    return error.code === Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED
  }
  return error instanceof MiniAppHttpError && error.code === Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED
}

/**
 * `@walnut/request` 的 `BusinessRequestError` → 小程序 `MiniAppHttpError`（保留 code / kind / meta /
 * sessionEnded 等流程字段）。`message` 口径：信封失败保持旧层的 `msg`（无信封时为 `HTTP <status>`），
 * 非 `[code] msg` 前缀的错误（刷新网络失败 / 端口覆盖文案）保持 `message`。
 */
export function toMiniAppHttpError(error: BusinessRequestError): MiniAppHttpError {
  if (error instanceof MiniAppHttpError) return error

  const prefixed = error.code > 0 && error.message.startsWith(`[${error.code}] `)
  const message = prefixed
    ? error.msg || error.message
    : error.message || error.msg || 'Unknown error'

  return new MiniAppHttpError(error.code, message, {
    msg: error.msg,
    kind: error.kind,
    ...(error.meta === undefined ? {} : { meta: error.meta }),
    ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.method === undefined ? {} : { method: error.method }),
    ...(error.path === undefined ? {} : { path: error.path }),
    ...(error.retryExhausted === undefined ? {} : { retryExhausted: error.retryExhausted }),
    ...(error.sessionEnded === undefined ? {} : { sessionEnded: error.sessionEnded }),
    cause: error,
  })
}

/**
 * 拦截器抛出的错误归一：业务层错误 → MiniAppHttpError；prepare 包裹的 `MiniAppSignChannelUnavailableError`
 * 解开 cause 原样抛（`ensureSignKey` 的 40122 能力拒绝包装是页面可判别的错误）；取消 / 原样错误透传。
 */
export function normalizeThrownError(error: unknown): unknown {
  if (error instanceof MiniAppHttpError || error instanceof MiniAppSignChannelUnavailableError) {
    return error
  }

  if (isBusinessRequestError(error)) {
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof MiniAppHttpError || cause instanceof MiniAppSignChannelUnavailableError) {
      return cause
    }
    if (isBusinessRequestError(cause)) return toMiniAppHttpError(cause)
    return toMiniAppHttpError(error)
  }

  return error
}

/** 供测试 / 调试：把任意 error 转成页面可消费的 MiniAppHttpError。 */
export function asMiniAppHttpError(error: unknown): MiniAppHttpError {
  if (error instanceof MiniAppHttpError) return error
  if (isBusinessRequestError(error)) return toMiniAppHttpError(error)
  const message = error instanceof Error ? error.message : 'Unknown error'
  return new MiniAppHttpError(0, message, {
    kind: 'business',
    ...(error === undefined ? {} : { cause: error }),
  })
}
