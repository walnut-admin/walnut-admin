import type { ValueOf } from 'easy-fns-ts'
import { WalnutAdminConstAuthHeaderKeys } from './cookie'

/**
 * 认证内核的「载体能力 / 登录通道 / 公开策略声明」契约（只放跨端共享声明与纯函数）。
 * 账号、角色与权限是全局模型；客户端形态（clientType）只表达载体能力，channel 表达登录方式。
 * 运行时行策略与强制点在 server。
 */

/**
 * 客户端形态（桌面端独立 clientType）。
 *
 * admin-web / admin-desktop / miniapp / mobile-app 四端；账号能力由全局角色与权限决定，
 * 不再由账号类别限制可使用的端。
 */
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

/** 未显式声明时使用的请求头 / body 字段名（服务端与端侧同一份约定） */
export const ClientTypeHeader = WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE
export const ClientTypeBodyField = 'clientType'

/** clientType 是否合法 */
export function isWalnutAdminClientType(value: unknown): value is IWalnutAdminClientType {
  return typeof value === 'string' && (ClientTypeList as readonly string[]).includes(value)
}

/** RT 交付通道：cookie = HttpOnly；body = 原生端从响应体拿 jti */
export type IWalnutAdminRefreshTokenTransport = 'cookie' | 'body'

/** 载体能力字段（可用于 LOGIN_CHANNEL_POLICY.requiredCarrierCapabilities） */
export type IWalnutAdminCarrierCapabilityKey =
  | 'capSolver'
  | 'mfaFactorUi'
  | 'qrConfirmUi'
  | 'opaqueClient'

/**
 * 载体能力（只描述技术上能做什么）。
 * - `refreshToken`：RT 交付通道（cookie / body）；
 * - `capSolver`：人机验证求解能力（ADR 0044：admin-web / admin-desktop / mobile-app 为 `cap-js`；
 *   miniapp 为 `cap-wx`（WXWebAssembly 适配的 cap.js 求解器，cap-wasm 二进制 + 路径加载 glue））；
 * - `sign`：请求签名通道（Round6 起四端统一 `browser`：浏览器式 HMAC + X-Timestamp + X-Nonce）；
 * - `mfaFactorUi`：载体是否具备 MFA 因子 UI（能力与是否被要求 MFA 正交）；
 * - `qrConfirmUi`：载体是否具备 QR 确认 UI；
 * - `opaqueClient`：载体是否具备 OPAQUE 客户端运行期（WASM / WebCrypto）。
 */
export interface IWalnutAdminCarrierCapabilities {
  clientType: IWalnutAdminClientType
  refreshToken: IWalnutAdminRefreshTokenTransport
  capSolver: 'cap-js' | 'cap-wx' | null
  /**
   * 请求签名通道。Round6 起四端统一 `browser`（浏览器式 X-Sign + X-Timestamp + X-Nonce）；
   * `'session'`（native per-session signKey）已退役，仅保留在联合类型里兼容旧读端，
   * 不再由任何载体声明，也不被 SignGuard 接受。
   */
  sign: 'browser' | 'session'
  mfaFactorUi: boolean
  qrConfirmUi: boolean
  opaqueClient: boolean
}

function freezeCarrierCapabilities(
  capabilities: IWalnutAdminCarrierCapabilities,
): IWalnutAdminCarrierCapabilities {
  return Object.freeze({ ...capabilities })
}

/** 四端载体能力（唯一真源；server / 前端共用） */
export const CLIENT_CAPABILITIES: Readonly<
  Record<IWalnutAdminClientType, IWalnutAdminCarrierCapabilities>
> = Object.freeze({
  [ClientType.ADMIN_WEB]: freezeCarrierCapabilities({
    clientType: ClientType.ADMIN_WEB,
    refreshToken: 'cookie',
    capSolver: 'cap-js',
    sign: 'browser',
    mfaFactorUi: true,
    qrConfirmUi: true,
    opaqueClient: true,
  }),
  [ClientType.ADMIN_DESKTOP]: freezeCarrierCapabilities({
    clientType: ClientType.ADMIN_DESKTOP,
    refreshToken: 'cookie',
    capSolver: 'cap-js',
    sign: 'browser',
    mfaFactorUi: true,
    qrConfirmUi: true,
    opaqueClient: true,
  }),
  [ClientType.MINIAPP]: freezeCarrierCapabilities({
    clientType: ClientType.MINIAPP,
    refreshToken: 'body',
    // 小程序经 WXWebAssembly 适配 cap.js 求解器（cap_wasm_bg.wasm）
    capSolver: 'cap-wx',
    sign: 'browser',
    mfaFactorUi: true,
    qrConfirmUi: true,
    // 小程序经 WXWebAssembly 承载 @serenity-kit/opaque 客户端协议
    opaqueClient: true,
  }),
  [ClientType.MOBILE_APP]: freezeCarrierCapabilities({
    clientType: ClientType.MOBILE_APP,
    refreshToken: 'body',
    capSolver: 'cap-js',
    sign: 'browser',
    mfaFactorUi: true,
    qrConfirmUi: true,
    opaqueClient: true,
  }),
})

/** 取载体能力；非法端按默认端处理（与 getClientProfile 的兼容口径一致） */
export function getCarrierCapabilities(
  clientType: IWalnutAdminClientType,
): IWalnutAdminCarrierCapabilities {
  return CLIENT_CAPABILITIES[clientType] ?? CLIENT_CAPABILITIES[DefaultClientType]
}

/** 载体是否具备某项能力（严格判定：未知端一律 false，默认拒绝） */
export function carrierSupportsCapability(
  clientType: IWalnutAdminClientType,
  capability: IWalnutAdminCarrierCapabilityKey,
): boolean {
  if (!isWalnutAdminClientType(clientType)) {
    return false
  }

  const capabilities = CLIENT_CAPABILITIES[clientType]

  if (capability === 'capSolver') {
    return capabilities.capSolver !== null
  }

  return capabilities[capability] === true
}

/** 载体是否具备 CAP 求解能力（替代散落的 `isBrowserClientType` 能力判断） */
export function carrierSupportsCap(clientType: IWalnutAdminClientType): boolean {
  return carrierSupportsCapability(clientType, 'capSolver')
}

/** 载体是否走浏览器类 RT 通道（cookie；即 admin-web / admin-desktop） */
export function isBrowserCapability(clientType: IWalnutAdminClientType): boolean {
  return (
    isWalnutAdminClientType(clientType) && CLIENT_CAPABILITIES[clientType].refreshToken === 'cookie'
  )
}

/**
 * 载体是否为原生端（无 cookie jar：当前为 miniapp / mobile-app）。
 * 以 RT 交付通道（非 cookie）为判据，不依赖 `sign` 通道值（该值四端已统一为 browser）。
 */
export function isNativeCapability(clientType: IWalnutAdminClientType): boolean {
  return isWalnutAdminClientType(clientType) && !isBrowserCapability(clientType)
}

/**
 * 登录通道（与 clientType 正交：同一个通道可以被多个载体使用）。
 * 历史 app-password 通道已随旧 `/auth/app/password/*` 硬切移除，不属于登录通道矩阵。
 */
export const LoginChannel = {
  OTP: 'otp',
  OPAQUE: 'opaque',
  WECHAT: 'wechat',
  OAUTH: 'oauth',
  QR: 'qr',
} as const

export type IWalnutAdminLoginChannel = ValueOf<typeof LoginChannel>

export function isWalnutAdminLoginChannel(value: unknown): value is IWalnutAdminLoginChannel {
  return typeof value === 'string' && Object.values(LoginChannel).includes(value as never)
}

/** 通道注册策略：是否允许通过该通道公共自助注册 */
export interface IWalnutAdminChannelRegistrationPolicy {
  selfSignup: boolean
}

/** 登录通道静态策略（允许载体 / 所需载体能力 / 注册） */
export interface IWalnutAdminLoginChannelPolicy {
  channel: IWalnutAdminLoginChannel
  /** null = 不按端类型收窄（仍受载体能力约束） */
  allowedClientTypes: readonly IWalnutAdminClientType[] | null
  requiredCarrierCapabilities: readonly IWalnutAdminCarrierCapabilityKey[]
  registration: IWalnutAdminChannelRegistrationPolicy
}

const SELF_SIGNUP: IWalnutAdminChannelRegistrationPolicy = Object.freeze({
  selfSignup: true,
})

const NO_SELF_SIGNUP: IWalnutAdminChannelRegistrationPolicy = Object.freeze({
  selfSignup: false,
})

/**
 * 登录通道静态策略：
 * OTP / OPAQUE / QR 四端可用；OAuth 仅 Web/Desktop；WeChat 仅小程序。
 * 历史 app-password 通道已移除，不在本矩阵内。
 */
export const LOGIN_CHANNEL_POLICY: Readonly<
  Record<IWalnutAdminLoginChannel, IWalnutAdminLoginChannelPolicy>
> = Object.freeze({
  [LoginChannel.OTP]: Object.freeze({
    channel: LoginChannel.OTP,
    allowedClientTypes: null,
    requiredCarrierCapabilities: Object.freeze([]),
    registration: SELF_SIGNUP,
  }),
  [LoginChannel.OPAQUE]: Object.freeze({
    channel: LoginChannel.OPAQUE,
    allowedClientTypes: null,
    requiredCarrierCapabilities: Object.freeze(['opaqueClient'] as const),
    registration: NO_SELF_SIGNUP,
  }),
  [LoginChannel.WECHAT]: Object.freeze({
    channel: LoginChannel.WECHAT,
    allowedClientTypes: Object.freeze([ClientType.MINIAPP]),
    requiredCarrierCapabilities: Object.freeze([]),
    registration: SELF_SIGNUP,
  }),
  [LoginChannel.OAUTH]: Object.freeze({
    channel: LoginChannel.OAUTH,
    allowedClientTypes: Object.freeze([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP]),
    requiredCarrierCapabilities: Object.freeze([]),
    registration: NO_SELF_SIGNUP,
  }),
  [LoginChannel.QR]: Object.freeze({
    channel: LoginChannel.QR,
    allowedClientTypes: null,
    requiredCarrierCapabilities: Object.freeze(['qrConfirmUi'] as const),
    registration: NO_SELF_SIGNUP,
  }),
})

/** 公共自助注册默认授予的最低权限角色 key（角色与权限仍是全局模型）。 */
export const PUBLIC_SIGNUP_DEFAULT_ROLE_KEY = 'app-user' as const

export type IWalnutAdminSignupDefaultRoleKey = typeof PUBLIC_SIGNUP_DEFAULT_ROLE_KEY

/** 公共自助注册策略：默认最低权限角色；不允许自助创建管理角色。 */
export interface IWalnutAdminRegistrationPolicy {
  defaultRoleKey: IWalnutAdminSignupDefaultRoleKey
  /** 管理角色不经自助注册入口创建 */
  adminSelfSignup: false
}

export const REGISTRATION_POLICY: IWalnutAdminRegistrationPolicy = Object.freeze({
  defaultRoleKey: PUBLIC_SIGNUP_DEFAULT_ROLE_KEY,
  adminSelfSignup: false,
})

/** 通道当前是否被载体形态 / 能力支持（默认拒绝未知输入） */
export function isChannelAllowedOnCarrier(
  clientType: IWalnutAdminClientType,
  channel: IWalnutAdminLoginChannel,
): boolean {
  if (!isWalnutAdminClientType(clientType) || !isWalnutAdminLoginChannel(channel)) {
    return false
  }

  const policy = LOGIN_CHANNEL_POLICY[channel]

  if (policy.allowedClientTypes !== null && !policy.allowedClientTypes.includes(clientType)) {
    return false
  }

  return policy.requiredCarrierCapabilities.every((capability) =>
    carrierSupportsCapability(clientType, capability),
  )
}

/** 该 clientType 默认允许的登录通道（策略行 NULL 时的继承值） */
export function getDefaultAllowedLoginChannels(
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminLoginChannel[] {
  if (!isWalnutAdminClientType(clientType)) {
    return Object.freeze([])
  }

  return Object.freeze(
    (Object.values(LoginChannel) as IWalnutAdminLoginChannel[]).filter((channel) =>
      isChannelAllowedOnCarrier(clientType, channel),
    ),
  )
}

/** 校验 allowed_login_channels 行值：合法通道枚举数组且无重复（空数组合法） */
export function isValidAllowedLoginChannels(
  value: unknown,
): value is readonly IWalnutAdminLoginChannel[] {
  if (!Array.isArray(value)) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (!isWalnutAdminLoginChannel(item) || seen.has(item)) return false
    seen.add(item)
  }
  return true
}

/**
 * 解析 allowed_login_channels 行值 → 生效白名单：
 * - NULL / undefined（继承）→ 该 clientType 的静态默认通道；
 * - 非法值 → 同样回落默认（由 service 记 invalid source）；
 * - 显式数组 → 与静态默认交集（策略行只能收窄，空数组 = 禁用全部通道）。
 */
export function resolveAllowedLoginChannelsForClient(
  clientType: IWalnutAdminClientType,
  rowValue: readonly IWalnutAdminLoginChannel[] | null | undefined,
): readonly IWalnutAdminLoginChannel[] {
  if (!isWalnutAdminClientType(clientType)) {
    return Object.freeze([])
  }

  const defaults = getDefaultAllowedLoginChannels(clientType)

  if (rowValue === null || rowValue === undefined || !isValidAllowedLoginChannels(rowValue)) {
    return defaults
  }

  if (rowValue.length === 0) {
    return Object.freeze([])
  }

  return Object.freeze(defaults.filter((channel) => rowValue.includes(channel)))
}

/** 通道公共自助注册决策（静态通道能力 + 动态开关；默认拒绝未知输入） */
export interface IWalnutAdminRegistrationPolicyDecision {
  allow: boolean
  /** 允许/待开启时使用的默认最低权限角色；通道不支持注册时为 null */
  defaultRoleKey: IWalnutAdminSignupDefaultRoleKey | null
  reason: 'allowed' | 'invalid_input' | 'signup_disabled' | 'channel_not_registrable'
}

export function resolveChannelRegistration(input: {
  channel: IWalnutAdminLoginChannel
  clientType: IWalnutAdminClientType
  newUserSignup: boolean
}): IWalnutAdminRegistrationPolicyDecision {
  const { channel, clientType, newUserSignup } = input

  if (!isWalnutAdminLoginChannel(channel) || !isWalnutAdminClientType(clientType)) {
    return { allow: false, defaultRoleKey: null, reason: 'invalid_input' }
  }

  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return { allow: false, defaultRoleKey: null, reason: 'channel_not_registrable' }
  }

  if (!LOGIN_CHANNEL_POLICY[channel].registration.selfSignup) {
    return { allow: false, defaultRoleKey: null, reason: 'channel_not_registrable' }
  }

  if (!newUserSignup) {
    return {
      allow: false,
      defaultRoleKey: REGISTRATION_POLICY.defaultRoleKey,
      reason: 'signup_disabled',
    }
  }

  return { allow: true, defaultRoleKey: REGISTRATION_POLICY.defaultRoleKey, reason: 'allowed' }
}

export type IWalnutAdminQrConfirmReason = 'allowed' | 'invalid_input' | 'carrier_unsupported'

export interface IWalnutAdminQrConfirmDecision {
  allow: boolean
  reason: IWalnutAdminQrConfirmReason
}

/**
 * QR 确认端能力纯规则：确认端必须具备 `qrConfirmUi`；未知 / 非法载体默认拒绝。
 * 登录身份由确认端自己的已认证会话决定，这里不再做账号类别限制。
 */
export function resolveQrConfirmation(input: {
  confirmerClientType: IWalnutAdminClientType
}): IWalnutAdminQrConfirmDecision {
  const { confirmerClientType } = input

  if (!isWalnutAdminClientType(confirmerClientType)) {
    return { allow: false, reason: 'invalid_input' }
  }

  if (!carrierSupportsCapability(confirmerClientType, 'qrConfirmUi')) {
    return { allow: false, reason: 'carrier_unsupported' }
  }

  return { allow: true, reason: 'allowed' }
}
