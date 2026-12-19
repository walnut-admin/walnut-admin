import type { ValueOf } from 'easy-fns-ts'
import type {
  IWalnutAdminCarrierCapabilities,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
  IWalnutAdminRealmSecurityFloor,
  IWalnutAdminRefreshTokenTransport,
} from './auth-policy'
import {
  CARRIER_REALM_CEILING,
  CLIENT_CAPABILITIES,
  ClientType,
  DefaultClientType,
  DefaultRealm,
  getCarrierCapabilities,
  getDefaultAllowedLoginChannels,
  isBrowserCapability,
  Realm,
  REALM_POLICY,
  REGISTRATION_POLICY,
} from './auth-policy'

/**
 * 兼容层：三维身份 / 能力 / 策略声明已统一迁到 `auth-policy.ts`（单真源）。
 * 本模块保留旧 `CLIENT_PROFILES` / `LOGIN_CHANNEL_ALLOWED_REALMS` / `createDefaultClientPolicy`
 * 等既有导出面（由新声明派生），避免消费者破坏；新代码优先直接消费 `auth-policy.ts`。
 */
export * from './auth-policy'

/**
 * legacy 映射：**只用于注册默认 / 历史解释 / 匿名入口**，不是任何会话或权限决策的权威。
 * 已登录账号的 realm 只读 `user.realm` / AT `realm`。
 */
const CLIENT_TYPE_REALM_MAP: Record<IWalnutAdminClientType, IWalnutAdminRealm> = {
  [ClientType.ADMIN_WEB]: Realm.ADMIN,
  [ClientType.ADMIN_DESKTOP]: Realm.ADMIN,
  [ClientType.MINIAPP]: Realm.APP,
  [ClientType.MOBILE_APP]: Realm.APP,
}

/**
 * @deprecated realm 权威是账号 `user.realm`：只允许注册默认 / 历史解释 / 测试，
 * 不得进入新的登录、会话、刷新、数据权限决策链。允许使用点由
 * `realm-authority.drift.spec.ts` 登记。
 */
export function getRealmByClientType(clientType: IWalnutAdminClientType): IWalnutAdminRealm {
  return CLIENT_TYPE_REALM_MAP[clientType] ?? DefaultRealm
}

/**
 * 载体画像（兼容视图，由 CLIENT_CAPABILITIES + CARRIER_REALM_CEILING 派生）。
 * `allowedRealms` 是载体静态允许域上限；`cap` / `mfaVerify` / `qrConfirm` 是旧字段名，
 * 新代码请直接读 `CLIENT_CAPABILITIES`（capSolver / mfaFactorUi / qrConfirmUi）。
 */
export interface IWalnutAdminClientProfile {
  clientType: IWalnutAdminClientType
  refreshToken: IWalnutAdminRefreshTokenTransport
  /** @deprecated 使用 CLIENT_CAPABILITIES[clientType].capSolver */
  cap: IWalnutAdminCarrierCapabilities['capSolver']
  /** 请求签名通道：浏览器 anonymous；原生端 per-session signKey */
  sign: IWalnutAdminCarrierCapabilities['sign']
  /** @deprecated 使用 CLIENT_CAPABILITIES[clientType].mfaFactorUi */
  mfaVerify: boolean
  /** @deprecated 使用 CLIENT_CAPABILITIES[clientType].qrConfirmUi */
  qrConfirm: boolean
  /** 该载体允许承载的账号域上限（静态天花板） */
  allowedRealms: readonly IWalnutAdminRealm[]
}

function freezeProfile(profile: IWalnutAdminClientProfile): IWalnutAdminClientProfile {
  return Object.freeze({
    ...profile,
    allowedRealms: Object.freeze([...profile.allowedRealms]),
  })
}

function profileOf(clientType: IWalnutAdminClientType): IWalnutAdminClientProfile {
  const capabilities = CLIENT_CAPABILITIES[clientType]

  return freezeProfile({
    clientType,
    refreshToken: capabilities.refreshToken,
    cap: capabilities.capSolver,
    sign: capabilities.sign,
    mfaVerify: capabilities.mfaFactorUi,
    qrConfirm: capabilities.qrConfirmUi,
    allowedRealms: CARRIER_REALM_CEILING[clientType],
  })
}

/** 四端载体画像（兼容视图；唯一真源见 CLIENT_CAPABILITIES / CARRIER_REALM_CEILING） */
export const CLIENT_PROFILES: Readonly<Record<IWalnutAdminClientType, IWalnutAdminClientProfile>> =
  Object.freeze({
    [ClientType.ADMIN_WEB]: profileOf(ClientType.ADMIN_WEB),
    [ClientType.ADMIN_DESKTOP]: profileOf(ClientType.ADMIN_DESKTOP),
    [ClientType.MINIAPP]: profileOf(ClientType.MINIAPP),
    [ClientType.MOBILE_APP]: profileOf(ClientType.MOBILE_APP),
  })

/** 取载体画像；非法端按默认端（admin-web）处理 */
export function getClientProfile(clientType: IWalnutAdminClientType): IWalnutAdminClientProfile {
  return CLIENT_PROFILES[clientType] ?? CLIENT_PROFILES[DefaultClientType]
}

/**
 * 新账号的默认账号域：由 REGISTRATION_POLICY 决定（默认 / 仅 app），不再从载体画像推导。
 * 保留 `clientType` 形参只为兼容既有调用面；其值不影响结果。
 */
export function getRegistrationRealm(_clientType?: IWalnutAdminClientType): IWalnutAdminRealm {
  return REGISTRATION_POLICY.defaultRealm
}

/** 是否使用 HttpOnly cookie 交付 RT（浏览器 / 桌面壳；与能力声明 refreshToken 同源） */
export function isBrowserClientType(clientType: IWalnutAdminClientType): boolean {
  return isBrowserCapability(clientType)
}

/** 端级新登录策略 */
export const ClientPolicyOnNewLogin = {
  /** 同设备已有现役会话 → 40109（显式策略选项，不再是默认） */
  REJECT: 'reject',
  /** 撤销旧会话后签发新会话（默认；`same_client` 下同账号同端只保留最新一台设备） */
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
 * `absoluteTtlSeconds` 为空表示按 realm 默认；`allowedLoginChannels` 是**生效值**
 * （行 NULL 已按静态 LOGIN_CHANNEL_POLICY 解析为默认允许通道；显式 [] = 禁用全部通道）；
 * `requireMfaSetup` 同样是生效值（行 NULL 按 REALM_POLICY 默认）。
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
  /** 该端允许的登录通道（生效白名单；空数组 = 全部禁用） */
  allowedLoginChannels: readonly IWalnutAdminLoginChannel[]
  requireDevice: boolean
  requireSign: boolean
  requireCap: boolean
  requireMfa: boolean
  /** 未绑定 MFA 的用户是否被拦（realm 默认 + 端级覆盖） */
  requireMfaSetup: boolean
  status: boolean
}

/**
 * 策略字段的生效来源（管理面观测维度）。
 * - `row`：`auth_client_policy` 行内显式值；
 * - `realm-floor`：未配置端被同 realm 已有行的最严档位收紧（不是本端行值）；
 * - `env`：历史 `AUTH_CLIENT_*` 兜底来源（env 治理起已不再产出，保留枚举值兼容旧诊断数据）；
 * - `default`：使用 `createDefaultClientPolicy` / 静态策略 / Policy Center 默认；
 * - `invalid`：行值非法，已回落到默认值（运维需要看日志修数据）。
 */
export const ClientPolicySource = {
  ROW: 'row',
  REALM_FLOOR: 'realm-floor',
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
  allowedLoginChannels: IWalnutAdminClientPolicySource
  requireDevice: IWalnutAdminClientPolicySource
  requireSign: IWalnutAdminClientPolicySource
  requireCap: IWalnutAdminClientPolicySource
  requireMfa: IWalnutAdminClientPolicySource
  requireMfaSetup: IWalnutAdminClientPolicySource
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
  /** 生效的绝对会话上限（秒）：行值 > 契约 / Policy Center 默认，恒 > 0 */
  absoluteTtlSeconds: number
  /** 乐观锁版本；缺行（继承）时为 0 */
  version: number
  /** 行更新时间（ISO）；缺行时为 null */
  updatedAt: string | null
  sources: IWalnutAdminClientPolicyFieldSources
}

/** 默认绝对会话上限（秒）：由 REALM_POLICY 派生（admin 7 天、app 30 天） */
export const DefaultAbsoluteTtlSeconds: Record<IWalnutAdminRealm, number> = {
  [Realm.ADMIN]: REALM_POLICY[Realm.ADMIN].defaultSessionTtlSeconds,
  [Realm.APP]: REALM_POLICY[Realm.APP].defaultSessionTtlSeconds,
}

/** realm 安全下限（兼容视图；唯一真源见 REALM_POLICY[realm].securityFloor） */
export const REALM_SECURITY_FLOOR: Readonly<
  Record<IWalnutAdminRealm, IWalnutAdminRealmSecurityFloor>
> = Object.freeze({
  [Realm.ADMIN]: REALM_POLICY[Realm.ADMIN].securityFloor,
  [Realm.APP]: REALM_POLICY[Realm.APP].securityFloor,
})

/**
 * 内置默认策略（DB / env 都未配置时使用；与 migration 初始行同源）。
 * 显式接收账号 realm：同一 clientType 在 admin / app 域下默认档位不同。
 */
export function createDefaultClientPolicy(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): IWalnutAdminClientPolicy {
  const realmPolicy = REALM_POLICY[realm] ?? REALM_POLICY[DefaultRealm]
  const floor = realmPolicy.securityFloor
  const capabilities = getCarrierCapabilities(clientType)
  const native = !isBrowserClientType(clientType)
  /**
   * CAP 由载体能力决定：四端都具备 CAP 求解能力（admin-web / admin-desktop / mobile-app
   * 为 `cap-js`；miniapp 为 `cap-wx` 的 WXWebAssembly 适配求解器），默认要求标准 CAP。
   */
  const requireCap = capabilities.capSolver !== null
  const requireMfa = native ? floor.requireMfa : false

  return {
    realm,
    clientType,
    // 默认同端新设备登录替换旧设备（replace / same_client；不同 clientType 不受影响）。
    // replace 不读 allowConcurrent / maxSessions；两者保持旧默认，供显式 reject / allow 沿用原语义。
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: ClientPolicyOnNewLogin.REPLACE,
    replaceScope: ClientPolicyReplaceScope.SAME_CLIENT,
    /**
     * null = 按 realm 内置默认（admin 7 天 / app 30 天）。行内显式值或
     * Policy Center 有界策略才会覆盖（`AUTH_DEFAULT_ABSOLUTE_TTL_*` env 已移除）。
     */
    absoluteTtlSeconds: null,
    allowedLoginChannels: getDefaultAllowedLoginChannels(realm, clientType),
    requireDevice: floor.requireDevice,
    //首方原生端用设备证明 + 简化签名，不降级为无签名
    requireSign: floor.requireSign,
    requireCap,
    requireMfa,
    requireMfaSetup: realmPolicy.mfaSetupRequired,
    status: true,
  }
}
