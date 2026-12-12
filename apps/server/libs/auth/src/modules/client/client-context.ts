import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import {
  ClientTypeBodyField,
  ClientTypeHeader,
  DefaultClientType,
  getRealmByClientType,
  isBrowserClientType,
  isWalnutAdminClientType,
} from '@walnut/contract'

/**
 * 请求解析出的端传输事实。K4 起**只描述事实、不做准入判定**：
 * 端允许集 / realm 约束由端点 metadata + `RealmGuard`（及 `AuthPolicyService`）统一执行，
 * controller / strategy / service 不再各自维护白名单。
 *
 * 来源优先级：`req.auth.declaration`（AuthContextMiddleware 已解析）优先；没有 AuthContext
 * 的纯函数调用方再按 header `x-client-type` → body `clientType` → query `clientType` → 默认
 * `admin-web` 解析。非法声明不再在这里抛 40099 —— 40099 由 RealmGuard 对消费声明的入口抛出。
 */
export interface IWalnutAdminClientContext {
  clientType: IWalnutAdminClientType
  realm: IWalnutAdminRealm
  isBrowser: boolean
  /** 是否显式声明（header/body/query 之一）；未声明时按默认端处理 */
  declared: boolean
}

interface IClientContextRequest {
  auth?: Pick<IWalnutAdminAuthContext, 'declaration'> | null
  headers?: Record<string, unknown>
  body?: unknown
  query?: unknown
}

function readString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string' && value[0].length > 0) {
    return value[0]
  }
  return undefined
}

function readBodyField(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') {
    return undefined
  }
  return readString((body as Record<string, unknown>)[ClientTypeBodyField])
}

function readQueryField(query: unknown): string | undefined {
  if (query === null || typeof query !== 'object') {
    return undefined
  }
  return readString((query as Record<string, unknown>)[ClientTypeBodyField])
}

function factsOf(clientType: IWalnutAdminClientType, declared: boolean): IWalnutAdminClientContext {
  return {
    clientType,
    realm: getRealmByClientType(clientType),
    isBrowser: isBrowserClientType(clientType),
    declared,
  }
}

/**
 * 从请求解析端传输事实。优先读 `req.auth.declaration`（与准入层同一事实源）；
 * 非法显式声明回落默认端（40099 由 RealmGuard 负责），本函数永不抛错。
 */
export function resolveClientTransportFacts(req: IClientContextRequest): IWalnutAdminClientContext {
  const declaration = req.auth?.declaration

  if (declaration !== undefined) {
    const clientType =
      declaration.valid && declaration.clientType !== null
        ? declaration.clientType
        : DefaultClientType

    return factsOf(clientType, declaration.source !== 'none')
  }

  const raw =
    readString(req.headers?.[ClientTypeHeader]) ??
    readBodyField(req.body) ??
    readQueryField(req.query)

  const clientType = raw !== undefined && isWalnutAdminClientType(raw) ? raw : DefaultClientType

  return factsOf(clientType, raw !== undefined)
}

/**
 * 响应体是否回传 RT jti —— 只看 **RT 行的 `client_type`**（服务端签发值），
 * 不看请求自报。浏览器 / 桌面壳只走 HttpOnly cookie：即使声明 miniapp 也不能从
 * body 拿到 jti；原生端没有 cookie jar，轮换后的新 jti 必须回 body。
 * 四个轮换端点（refresh / mfa / totp / webauthn）与 OTP 登录共用，避免 5 处漂移。
 */
export function shouldExposeRefreshTokenInBody(rtRowClientType: IWalnutAdminClientType): boolean {
  return !isBrowserClientType(rtRowClientType)
}
