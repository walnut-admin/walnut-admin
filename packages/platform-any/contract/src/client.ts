import type { ValueOf } from 'easy-fns-ts'
import { WalnutAdminConstAuthHeaderKeys } from './cookie'

/**
 * 多端认证内核的「三维身份」契约（P1，2026-12-11）。
 *
 * 本模块只放**可跨端共享**的枚举、映射与纯函数；表结构、策略读取与强制开关在 server。
 * 规则（认证多端升级计划 §2.3）：
 * 1. `realm` 是账号域 / 权限域（admin 后台、app C 端），不是端类型；
 * 2. `clientType` 是客户端形态，一个 realm 可挂多个 clientType；
 * 3. `deviceId` 由服务端签发，只用于设备维度。
 */

/** 账号域 / 权限域 */
export const Realm = {
  ADMIN: 'admin',
  APP: 'app',
} as const

export type IWalnutAdminRealm = ValueOf<typeof Realm>

export const RealmList = [Realm.ADMIN, Realm.APP] as const

/** 客户端形态（D3：桌面端独立 clientType、共享 admin realm） */
export const ClientType = {
  ADMIN_WEB: 'admin-web',
  ADMIN_DESKTOP: 'admin-desktop',
  MINIAPP: 'miniapp',
  MOBILE_APP: 'mobile-app',
} as const

export type IWalnutAdminClientType = ValueOf<typeof ClientType>

export const ClientTypeList = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
] as const

/** 默认端（未显式声明 clientType 的既有客户端按 admin-web 处理，保证零回归） */
export const DefaultClientType = ClientType.ADMIN_WEB

/** 默认账号域 */
export const DefaultRealm = Realm.ADMIN

/** 未显式声明时使用的请求头 / body 字段名（服务端与端侧同一份约定） */
export const ClientTypeHeader = WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE
export const ClientTypeBodyField = 'clientType'

const CLIENT_TYPE_REALM_MAP: Record<IWalnutAdminClientType, IWalnutAdminRealm> = {
  [ClientType.ADMIN_WEB]: Realm.ADMIN,
  [ClientType.ADMIN_DESKTOP]: Realm.ADMIN,
  [ClientType.MINIAPP]: Realm.APP,
  [ClientType.MOBILE_APP]: Realm.APP,
}

/** 浏览器 / 桌面壳（cookie 通道）；其余走 body/header RT 通道 */
const BROWSER_CLIENT_TYPES: ReadonlySet<IWalnutAdminClientType> = new Set([
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
])

/** clientType 是否合法 */
export function isWalnutAdminClientType(value: unknown): value is IWalnutAdminClientType {
  return typeof value === 'string' && (ClientTypeList as readonly string[]).includes(value)
}

/** realm 是否合法 */
export function isWalnutAdminRealm(value: unknown): value is IWalnutAdminRealm {
  return value === Realm.ADMIN || value === Realm.APP
}

/** clientType → realm（非法值回落到 admin realm，调用方负责先做合法性校验） */
export function getRealmByClientType(clientType: IWalnutAdminClientType): IWalnutAdminRealm {
  return CLIENT_TYPE_REALM_MAP[clientType] ?? DefaultRealm
}

/** 是否使用 HttpOnly cookie 交付 RT（浏览器 / 桌面壳） */
export function isBrowserClientType(clientType: IWalnutAdminClientType): boolean {
  return BROWSER_CLIENT_TYPES.has(clientType)
}

/** 端级新登录策略 */
export const ClientPolicyOnNewLogin = {
  /** 同设备已有现役会话 → 40109（P1 之前的默认行为） */
  REJECT: 'reject',
  /** 撤销旧会话后签发新会话 */
  REPLACE: 'replace',
  /** 允许并存（受 maxSessions 约束） */
  ALLOW: 'allow',
} as const

export type IWalnutAdminClientPolicyOnNewLogin = ValueOf<typeof ClientPolicyOnNewLogin>

/** 替换范围 */
export const ClientPolicyReplaceScope = {
  SAME_CLIENT: 'same_client',
  ALL_CLIENTS: 'all_clients',
} as const

export type IWalnutAdminClientPolicyReplaceScope = ValueOf<typeof ClientPolicyReplaceScope>

/**
 * 端级策略（`auth_client_policy` 行的跨端形状）。
 *
 * `absoluteTtlSeconds` 为空表示按 realm 默认（admin 7 天 / app 30 天，D5）。
 */
export interface IWalnutAdminClientPolicy {
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  /** 是否允许同端多设备并发会话 */
  allowConcurrent: boolean
  /** 是否允许 token 跨端共享（默认 false；跨端混用一律拒绝） */
  shareToken: boolean
  /** 每用户每端的最大会话数 */
  maxSessions: number
  onNewLogin: IWalnutAdminClientPolicyOnNewLogin
  replaceScope: IWalnutAdminClientPolicyReplaceScope
  /** 绝对会话上限（秒）；null = 按 realm 默认 */
  absoluteTtlSeconds: number | null
  requireDevice: boolean
  requireSign: boolean
  requireCap: boolean
  requireMfa: boolean
  status: boolean
}

/** D5 默认绝对会话上限（秒）：admin 7 天、app 30 天 */
export const DefaultAbsoluteTtlSeconds: Record<IWalnutAdminRealm, number> = {
  [Realm.ADMIN]: 7 * 24 * 60 * 60,
  [Realm.APP]: 30 * 24 * 60 * 60,
}

/** 内置默认策略（DB / env 都未配置时使用；与 migration 的初始行同源） */
export function createDefaultClientPolicy(
  clientType: IWalnutAdminClientType,
): IWalnutAdminClientPolicy {
  const realm = getRealmByClientType(clientType)
  const native = !isBrowserClientType(clientType)

  return {
    realm,
    clientType,
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: ClientPolicyOnNewLogin.REJECT,
    replaceScope: ClientPolicyReplaceScope.SAME_CLIENT,
    absoluteTtlSeconds: null,
    requireDevice: true,
    // P1-7：首方原生端用设备证明 + 简化签名，不降级为无签名
    requireSign: true,
    requireCap: !native,
    requireMfa: false,
    status: true,
  }
}
