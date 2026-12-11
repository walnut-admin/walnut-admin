import type { IWalnutAdminClientType } from '@walnut/contract'
import {
  ClientTypeBodyField,
  ClientTypeHeader,
  DefaultClientType,
  isWalnutAdminClientType,
} from '@walnut/contract'

/**
 * Guard 链里的 clientType 解析（P1-7，2026-12-11）。
 *
 * 权威顺序：
 * 1. `request.user.ct` —— 已登录请求的 AT claim 由服务端签发，是**权威值**；
 * 2. header `x-client-type` → body.clientType → query.clientType —— 未登录请求的声明；
 * 3. 默认 `admin-web`（最严格档位：Device/Sign/CAP 全开）。
 *
 * 非法声明**不抛错**（Guard 层不负责登录入参校验）：回落默认端 = 按最严档位处理，
 * 这是 fail-closed。登录入口自身仍由 `resolveClientContext` 做 40099 校验。
 */
function readString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0]
  }
  return undefined
}

export interface IGuardClientTypeRequest {
  headers?: Record<string, unknown>
  body?: unknown
  query?: unknown
  user?: { ct?: IWalnutAdminClientType } | null
}

export function resolveGuardRequestClientType(
  request: IGuardClientTypeRequest,
): IWalnutAdminClientType {
  const fromToken = request.user?.ct
  if (isWalnutAdminClientType(fromToken)) {
    return fromToken
  }

  const headerValue = readString(request.headers?.[ClientTypeHeader])
  if (isWalnutAdminClientType(headerValue)) {
    return headerValue
  }

  const body = request.body as Record<string, unknown> | undefined
  const bodyValue = readString(body?.[ClientTypeBodyField])
  if (isWalnutAdminClientType(bodyValue)) {
    return bodyValue
  }

  const query = request.query as Record<string, unknown> | undefined
  const queryValue = readString(query?.[ClientTypeBodyField])
  if (isWalnutAdminClientType(queryValue)) {
    return queryValue
  }

  return DefaultClientType
}
