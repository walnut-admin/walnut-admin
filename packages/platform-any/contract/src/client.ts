import type { ValueOf } from 'easy-fns-ts'
import { WalnutAdminConstAuthHeaderKeys } from './cookie'

/**
 * 多端认证内核的「三维身份」契约。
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

/** 客户端形态（桌面端独立 clientType、共享 admin realm） */
export const ClientType = {
  ADMIN_WEB: 'admin-web',
  ADMIN_DESKTOP: 'admin-desktop',
  /** 管理员手机 APP（admin realm；QR 扫码确认端，RT 走 body —— 原生端无 cookie jar） */
  ADMIN_MOBILE: 'admin-mobile',
  MINIAPP: 'miniapp',
  MOBILE_APP: 'mobile-app',
} as const

export type IWalnutAdminClientType = ValueOf<typeof ClientType>

export const ClientTypeList = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.ADMIN_MOBILE,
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
  [ClientType.ADMIN_MOBILE]: Realm.ADMIN,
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
  /** 同设备已有现役会话 → 40109（之前的默认行为） */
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
 * `absoluteTtlSeconds` 为空表示按 realm 默认（admin 7 天 / app 30 天）。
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

/**
 * 策略字段的生效来源（管理面观测维度）。
 * - `row`：`auth_client_policy` 行内显式值；
 * - `env`：行缺失 / 字段 NULL，由 `AUTH_CLIENT_*` 兜底；
 * - `default`：env 也未配置，使用 `createDefaultClientPolicy`；
 * - `invalid`：行值或 env 值非法，已回落到 env / 默认值（运维需要看日志修数据）。
 */
export const ClientPolicySource = {
  ROW: 'row',
  ENV: 'env',
  DEFAULT: 'default',
  INVALID: 'invalid',
} as const

export type IWalnutAdminClientPolicySource = ValueOf<typeof ClientPolicySource>

/** 每个配置字段的生效来源（`status` 不参与继承：无行 = 启用） */
export interface IWalnutAdminClientPolicyFieldSources {
  allowConcurrent: IWalnutAdminClientPolicySource
  shareToken: IWalnutAdminClientPolicySource
  maxSessions: IWalnutAdminClientPolicySource
  onNewLogin: IWalnutAdminClientPolicySource
  replaceScope: IWalnutAdminClientPolicySource
  absoluteTtlSeconds: IWalnutAdminClientPolicySource
  requireDevice: IWalnutAdminClientPolicySource
  requireSign: IWalnutAdminClientPolicySource
  requireCap: IWalnutAdminClientPolicySource
  requireMfa: IWalnutAdminClientPolicySource
  status: IWalnutAdminClientPolicySource
}

/**
 * 策略管理视图（wire 形状）：每个配置字段的**生效值** + 来源 + 乐观锁版本。
 * 运行时 `IWalnutAdminClientPolicy` 保持轻量；version / updatedAt / sources 只属于
 * 管理面，不污染登录链路。
 */
export interface IWalnutAdminClientPolicyAdminView extends Omit<
  IWalnutAdminClientPolicy,
  'absoluteTtlSeconds'
> {
  /** 生效的绝对会话上限（秒）：行值 > env > 内置默认，恒 > 0 */
  absoluteTtlSeconds: number
  /** 乐观锁版本；缺行（继承）时为 0 */
  version: number
  /** 行更新时间（ISO）；缺行时为 null */
  updatedAt: string | null
  sources: IWalnutAdminClientPolicyFieldSources
}

/** 默认绝对会话上限（秒）：admin 7 天、app 30 天 */
export const DefaultAbsoluteTtlSeconds: Record<IWalnutAdminRealm, number> = {
  [Realm.ADMIN]: 7 * 24 * 60 * 60,
  [Realm.APP]: 30 * 24 * 60 * 60,
}

/** 内置默认策略（DB / env 都未配置时使用；与 migration 的初始行同源） */
export function createDefaultClientPolicy(
  clientType: IWalnutAdminClientType,
): IWalnutAdminClientPolicy {
  const realm = getRealmByClientType(clientType)
  /**
   * 需要人机验证（CAP）的端：只有浏览器 admin-web。
   * `admin-desktop` 虽是 cookie 通道，但它是**已配置的独立档位**（桌面壳自带本地信任边界），
   * 迁移 179344 的种子给 `require_cap=false`；两份默认必须一致，否则「表里有没有行」
   * 会改变产品行为。原生端（miniapp / mobile-app）同样不要求 CAP。
   */
  const requireCap = clientType === ClientType.ADMIN_WEB

  /**
   * `admin-mobile` 是**显式档位**，不靠上面的 `requireCap` 兜底：手机 APP 的会话比
   * web / desktop 更紧（每用户 3 个），且同端新登录替换旧会话而不是 40109。
   * `requireCap=false` 只有在 Auth 内核（K）落地 admin-mobile 原生预认证 CAP 契约后
   * 才有意义；在那之前登录仍会被 CAP 拦住，但默认策略本身就是产品口径。
   */
  if (clientType === ClientType.ADMIN_MOBILE) {
    return {
      realm,
      clientType,
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 3,
      onNewLogin: ClientPolicyOnNewLogin.REPLACE,
      replaceScope: ClientPolicyReplaceScope.SAME_CLIENT,
      absoluteTtlSeconds: null,
      requireDevice: true,
      requireSign: true,
      requireCap: false,
      requireMfa: false,
      status: true,
    }
  }

  return {
    realm,
    clientType,
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: ClientPolicyOnNewLogin.REJECT,
    replaceScope: ClientPolicyReplaceScope.SAME_CLIENT,
    /**
     * null = 按 realm 内置默认（admin 7 天 / app 30 天），并让
     * `AUTH_DEFAULT_ABSOLUTE_TTL_*` 的 env 兜底保持生效。行内显式值才会覆盖 env。
     */
    absoluteTtlSeconds: null,
    requireDevice: true,
    //首方原生端用设备证明 + 简化签名，不降级为无签名
    requireSign: true,
    requireCap,
    requireMfa: false,
    status: true,
  }
}
