import type { ValueOf } from 'easy-fns-ts'
import type {
  IWalnutAdminCarrierCapabilities,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRefreshTokenTransport,
} from './auth-policy'
import {
  CLIENT_CAPABILITIES,
  ClientType,
  DefaultClientType,
  getCarrierCapabilities,
  getDefaultAllowedLoginChannels,
  isBrowserCapability,
} from './auth-policy'

/**
 * 兼容层：载体能力 / 通道 / 策略声明已统一迁到 `auth-policy.ts`（单真源）。
 * 本模块保留 `CLIENT_PROFILES` / `createDefaultClientPolicy` 等既有导出面（由新声明派生），
 * 避免消费者破坏；新代码优先直接消费 `auth-policy.ts`。
 */
export * from './auth-policy'

/**
 * 载体画像（兼容视图，由 CLIENT_CAPABILITIES 派生）。
 * `cap` / `mfaVerify` / `qrConfirm` 是旧字段名，新代码请直接读 `CLIENT_CAPABILITIES`
 *（capSolver / mfaFactorUi / qrConfirmUi）。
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
}

function freezeProfile(profile: IWalnutAdminClientProfile): IWalnutAdminClientProfile {
  return Object.freeze({ ...profile })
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
  })
}

/** 四端载体画像（兼容视图；唯一真源见 CLIENT_CAPABILITIES） */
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
 * `absoluteTtlSeconds` 为空表示按 clientType 默认；`allowedLoginChannels` 是**生效值**
 * （行 NULL 已按静态 LOGIN_CHANNEL_POLICY 解析为默认允许通道；显式 [] = 禁用全部通道）；
 * MFA 义务由角色属性与本行策略共同决定，合同默认不额外要求 MFA。
 */
export interface IWalnutAdminClientPolicy {
  clientType: IWalnutAdminClientType
  /** 是否允许同端多设备并发会话 */
  allowConcurrent: boolean
  /** 是否允许 token 跨端共享（默认 false；跨端混用一律拒绝） */
  shareToken: boolean
  /** 每用户每端的最大会话数 */
  maxSessions: number
  onNewLogin: IWalnutAdminClientPolicyOnNewLogin
  replaceScope: IWalnutAdminClientPolicyReplaceScope
  /** 绝对会话上限（秒）；null = 按 clientType 默认 */
  absoluteTtlSeconds: number | null
  /** 该端允许的登录通道（生效白名单；空数组 = 全部禁用） */
  allowedLoginChannels: readonly IWalnutAdminLoginChannel[]
  requireDevice: boolean
  requireSign: boolean
  requireCap: boolean
  requireMfa: boolean
  /** 未绑定 MFA 的用户是否被拦（端策略；角色 require_mfa 另行合流） */
  requireMfaSetup: boolean
  status: boolean
}

/**
 * 策略字段的生效来源（管理面观测维度）。
 * - `row`：`auth_client_policy` 行内显式值；
 * - `env`：历史 `AUTH_CLIENT_*` 兜底来源（env 治理起已不再产出，保留枚举值兼容旧诊断数据）；
 * - `default`：使用 `createDefaultClientPolicy` / 静态策略 / Policy Center 默认；
 * - `invalid`：行值非法，已回落到默认值（运维需要看日志修数据）。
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

/** 默认绝对会话上限（秒）：admin 端 7 天，miniapp / mobile-app 30 天 */
export const DefaultAbsoluteTtlSeconds: Readonly<Record<IWalnutAdminClientType, number>> =
  Object.freeze({
    [ClientType.ADMIN_WEB]: 7 * 24 * 60 * 60,
    [ClientType.ADMIN_DESKTOP]: 7 * 24 * 60 * 60,
    [ClientType.MINIAPP]: 30 * 24 * 60 * 60,
    [ClientType.MOBILE_APP]: 30 * 24 * 60 * 60,
  })

/**
 * 内置默认策略（DB / env 都未配置时使用；与 migration 初始行同源）。
 * 默认安全义务为 device + sign；CAP 随载体能力；MFA 只由角色属性与端策略开启。
 */
export function createDefaultClientPolicy(
  clientType: IWalnutAdminClientType,
): IWalnutAdminClientPolicy {
  const capabilities = getCarrierCapabilities(clientType)
  /**
   * CAP 由载体能力决定：四端都具备 CAP 求解能力（admin-web / admin-desktop / mobile-app
   * 为 `cap-js`；miniapp 为 `cap-wx` 的 WXWebAssembly 适配求解器），默认要求标准 CAP。
   */
  const requireCap = capabilities.capSolver !== null

  return {
    clientType,
    // 默认同端新设备登录替换旧设备（replace / same_client；不同 clientType 不受影响）。
    // replace 不读 allowConcurrent / maxSessions；两者保持旧默认，供显式 reject / allow 沿用原语义。
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: ClientPolicyOnNewLogin.REPLACE,
    replaceScope: ClientPolicyReplaceScope.SAME_CLIENT,
    /**
     * null = 按 clientType 内置默认（admin 端 7 天 / 原生端 30 天）。行内显式值或
     * Policy Center 有界策略才会覆盖（`AUTH_DEFAULT_ABSOLUTE_TTL_*` env 已移除）。
     */
    absoluteTtlSeconds: null,
    allowedLoginChannels: getDefaultAllowedLoginChannels(clientType),
    requireDevice: true,
    // 首方原生端用设备证明 + 简化签名，不降级为无签名
    requireSign: true,
    requireCap,
    requireMfa: false,
    requireMfaSetup: false,
    status: true,
  }
}
