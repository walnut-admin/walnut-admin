import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { AuthRoutes, ClientType, Realm, SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'

/**
 * 手机 APP 是单载体客户端：clientType 固定 mobile-app，不再按构建期 target 出双包。
 * realm 由登录账号决定（AT claim）；端点准入只按当前会话 realm，没有 header 逃生口。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/auth-realm-from-account-plan.md §2/§4
 */

/** 固定 clientType：服务端据此选择载体的 RT 通道 / 签名通道 / 审计标签。 */
export const MOBILE_APP_CLIENT_TYPE: IWalnutAdminClientType = ClientType.MOBILE_APP

/**
 * native 签名通道 UA：mobile-app 与 miniapp 共用服务端同一条 native signKey 通道
 * （SignGuard 按 AT `ct` 选择 `MINIAPP_SIGN_UA` 与服务）。
 */
export const MOBILE_APP_SIGN_UA: string = MINIAPP_SIGN_UA

/** 只有 admin realm 会话允许的管理员能力端点。 */
const ADMIN_REALM_ONLY_PREFIXES: readonly string[] = Object.freeze([
  // MFA 状态 / 第二因子
  AuthRoutes.MFA,
  SystemRoutes.USER_MFA_TOTP,
  SystemRoutes.USER_MFA_WEBAUTHN,
  SystemEndpointRoutes.USER_ME_MFA_STATUS,
  // 管理员口令（OPAQUE）
  AuthRoutes.OPAQUE_ADMIN,
  // 浏览器 OAuth 只对 admin-web / admin-desktop 开放
  AuthRoutes.GOOGLE,
  '/auth/oauth',
])

/**
 * 登录后才允许的双域端点（admin / app 会话都可用；匿名拒绝）。
 * - 扫码确认由服务端按票 targetRealm / 确认端 realm 严格校验（同域矩阵）；
 * - 统一 OPAQUE 自助入口（register / change-password / reauth / status / forget）对
 *   admin / app 双域会话开放（服务端 `@RequireRealm(Realm.ADMIN, Realm.APP)`）。
 */
const AUTHENTICATED_DUAL_REALM_PREFIXES: readonly string[] = Object.freeze([
  AuthRoutes.QR,
  AuthRoutes.OPAQUE_USER,
])

/** 只有 app realm 会话（或登录前的 app 入口）允许的 app 自助端点。 */
const APP_REALM_ONLY_PREFIXES: readonly string[] = Object.freeze([
  // 旧 app 能力探测 / app 兼容端点
  AuthRoutes.APP,
])

/** 只属于小程序的入口：mobile-app 载体永远不调用。 */
const MINIAPP_ONLY_PREFIXES: readonly string[] = Object.freeze([AuthRoutes.WECHAT])

function matchesPathPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

export class MobileRealmEndpointError extends Error {
  readonly path: string
  readonly realm: IWalnutAdminRealm | null

  constructor(realm: IWalnutAdminRealm | null, path: string) {
    super(
      `[mobile-app] ${realm ?? 'anonymous'} session must not call ${path}: ` +
        'endpoints are gated by the session realm, not a client header',
    )
    this.name = 'MobileRealmEndpointError'
    this.realm = realm
    this.path = path
  }
}

/**
 * 会话 realm × 端点的静态约束：admin realm 才能用管理员能力端点；app realm /
 * 登录前（null）拒绝它们；app 兼容端点仅 app realm 可调用；扫码确认（QR）与统一
 * OPAQUE 自助入口是登录后双域端点（登录前拒绝）；统一 OPAQUE 登录 / 能力探测对
 * 匿名与管理侧 / app 侧会话放行；小程序入口恒拒绝。只接收会话 realm 一个输入。
 */
export function assertRealmAllowsRequest(realm: IWalnutAdminRealm | null, path: string): void {
  if (!path.startsWith('/')) {
    throw new MobileRealmEndpointError(realm, path)
  }

  if (MINIAPP_ONLY_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix))) {
    throw new MobileRealmEndpointError(realm, path)
  }

  if (realm === Realm.ADMIN) {
    if (APP_REALM_ONLY_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix))) {
      throw new MobileRealmEndpointError(realm, path)
    }
    return
  }

  if (
    realm === null &&
    AUTHENTICATED_DUAL_REALM_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix))
  ) {
    throw new MobileRealmEndpointError(realm, path)
  }

  if (ADMIN_REALM_ONLY_PREFIXES.some((prefix) => matchesPathPrefix(path, prefix))) {
    throw new MobileRealmEndpointError(realm, path)
  }
}
