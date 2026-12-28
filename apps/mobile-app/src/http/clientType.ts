import type { IWalnutAdminClientType } from '@walnut/contract'
import { AuthRoutes, ClientType, SecurityRoutes, SystemEndpointRoutes } from '@walnut/contract'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'

/**
 * 手机 APP 是单载体客户端：clientType 固定 mobile-app，不再按构建期 target 出双包。
 * 请求准入只由载体能力、当前登录态与服务端权限/策略决定，没有 header 或构建期逃生口。
 */

/** 固定 clientType：服务端据此选择载体的 RT 通道 / 签名通道 / 审计标签。 */
export const MOBILE_APP_CLIENT_TYPE: IWalnutAdminClientType = ClientType.MOBILE_APP

/**
 * native 端浏览器式签名 raw 的固定 UA：mobile-app 与 miniapp 共用 `MINIAPP_SIGN_UA`
 * （server SignGuard 对 native 按 clientType 固定选它；不是 HTTP User-Agent 头）。
 */
export const MOBILE_APP_SIGN_UA: string = MINIAPP_SIGN_UA

/** 浏览器 OAuth 仅 Web / Desktop 承载；mobile-app 调用的任何账号都不应发起这条流程。 */
const BROWSER_OAUTH_PREFIXES: readonly string[] = Object.freeze([AuthRoutes.GOOGLE, '/auth/oauth'])

/**
 * 匿名登录前可访问的公共/引导端点。除此之外的端点在本地先拒绝；
 * 已认证后的业务权限、角色要求、MFA/CAP 与审计均由服务端判定。
 */
const PUBLIC_BOOTSTRAP_PREFIXES: readonly string[] = Object.freeze([
  AuthRoutes.OTP,
  AuthRoutes.OPAQUE_LOGIN,
  AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_SEND,
  AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_START,
  AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_FINISH,
  AuthRoutes.CAPABILITIES,
  AuthRoutes.APP_CAPABILITIES,
  AuthRoutes.PASSWORD,
  AuthRoutes.REFRESH,
  AuthRoutes.SIGNOUT,
  SecurityRoutes.CAP_CHALLENGE,
  SecurityRoutes.CAP_REDEEM,
  SecurityRoutes.SIGN_CHALLENGE,
  SecurityRoutes.SIGN_INITIAL,
  SecurityRoutes.SIGN_AES_KEY,
  SystemEndpointRoutes.DEVICE_INITIAL,
])

/** 只属于小程序的入口：mobile-app 载体永远不调用。 */
const MINIAPP_ONLY_PREFIXES: readonly string[] = Object.freeze([AuthRoutes.WECHAT])

function matchesPathPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

export class MobileEndpointAccessError extends Error {
  readonly path: string
  readonly authenticated: boolean

  constructor(path: string, authenticated: boolean) {
    super(
      `[mobile-app] ${authenticated ? 'authenticated' : 'anonymous'} session must not call ${path}: ` +
        'not allowed for this carrier or login state',
    )
    this.name = 'MobileEndpointAccessError'
    this.authenticated = authenticated
    this.path = path
  }
}

/**
 * mobile-app 载体准入：
 * - 非相对路径直接拒绝；
 * - 小程序专属入口、浏览器 OAuth 恒拒绝（载体差异）；
 * - 匿名只允许公共登录/引导端点；已认证后不按账号类别拦截，服务端按角色/权限/策略裁决。
 */
export function assertMobileEndpointAllowed(path: string, authenticated: boolean): void {
  if (!path.startsWith('/')) {
    throw new MobileEndpointAccessError(path, authenticated)
  }

  if (
    MINIAPP_ONLY_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix)) ||
    BROWSER_OAUTH_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix))
  ) {
    throw new MobileEndpointAccessError(path, authenticated)
  }

  if (!authenticated) {
    if (!PUBLIC_BOOTSTRAP_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix))) {
      throw new MobileEndpointAccessError(path, authenticated)
    }
  }
}
