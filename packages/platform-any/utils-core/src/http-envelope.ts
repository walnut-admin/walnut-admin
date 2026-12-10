/**
 * 统一响应信封 `{ code, msg, data }` 的**平台无关解析**（`@walnut/contract` 的 `ResponseBase`）。
 *
 * 为什么在本包而不是各端 http 层：信封判定是**跨端 wire 语义**（`20000` = SUCCESS、非 2xx
 * 兜底），小程序（axios + `@wevu/web-apis`）与 mobile-app（fetch）各写一份必然漂移。
 * 本模块不碰 axios / fetch / 微信全局，只吃 `status + body`；失败结果由各端自己包成
 * 本端的错误类型（`MiniAppHttpError` / `FetchHttpError`），共享的是判据而不是错误类。
 *
 * `body` 的字符串兜底覆盖非 JSON content-type（小程序 XHR shim 在部分 content-type 下只给
 * `responseText`）；解析失败时信封为 `undefined`，由状态码兜底成 `HTTP <status>`。
 */

import type { ResponseBase } from '@walnut/contract/response'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'

/** 解析结果：`ok` 收窄后各端直接取 `data` 或抛自己的错误类型。 */
export type ResponseEnvelopeResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: number; message: string }

/**
 * 解析响应信封：非 2xx 或业务码不是 `SUCCESS` 时返回失败结果（不抛错）。
 *
 * 失败结果的 `code` 优先取后端业务码，信封缺失 / 不可解析时退回 HTTP 状态码；
 * `message` 同理（`msg` 缺失时 `HTTP <status>`）。
 */
export function parseResponseEnvelope<T>(
  statusCode: number,
  body: unknown,
): ResponseEnvelopeResult<T> {
  const payload: ResponseBase<T> | undefined =
    typeof body === 'string'
      ? safeJsonParse<ResponseBase<T>>(body)
      : (body as ResponseBase<T> | undefined)

  if (
    statusCode < 200 ||
    statusCode >= 300 ||
    payload?.code !== WalnutAdminConstAppResponseCode.SUCCESS
  ) {
    return {
      ok: false,
      code: payload?.code ?? statusCode,
      message: payload?.msg ?? `HTTP ${statusCode}`,
    }
  }

  return { ok: true, data: payload.data }
}

function safeJsonParse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}
