import type { ValueOf } from 'easy-fns-ts'
import { WalnutAdminConstAuthHeaderKeys } from './cookie'

/**
 * 认证内核的「三维身份 + 能力 / 策略声明」契约（只放跨端共享声明与纯函数）。
 * realm 是账号域、clientType 是载体能力与静态域上限、channel 是登录方式；
 * 运行时行策略与强制点在 server。细节见
 * apps/docs/src/zh-CN/content/plans/auth-realm-capability-unification-plan.md §2。
 */

/** 账号域 / 权限域 */
export const Realm = {
  ADMIN: 'admin',
  APP: 'app',
} as const

export type IWalnutAdminRealm = ValueOf<typeof Realm>

export const RealmList = [Realm.ADMIN, Realm.APP] as const

/**
 * 客户端形态（桌面端独立 clientType）。
 *
 * admin-web / admin-desktop / miniapp / mobile-app 四端；管理员与普通用户共享同一套
 * 载体能力声明，具体 `(realm, clientType)` 是否可用由静态上限 + 策略行收窄。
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

/** 默认账号域（仅历史解释 / 默认值；realm 权威是账号 `user.realm`） */
export const DefaultRealm = Realm.ADMIN

/** 未显式声明时使用的请求头 / body 字段名（服务端与端侧同一份约定） */
export const ClientTypeHeader = WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE
export const ClientTypeBodyField = 'clientType'

/** clientType 是否合法 */
export function isWalnutAdminClientType(value: unknown): value is IWalnutAdminClientType {
  return typeof value === 'string' && (ClientTypeList as readonly string[]).includes(value)
}

/** realm 是否合法 */
export function isWalnutAdminRealm(value: unknown): value is IWalnutAdminRealm {
  return value === Realm.ADMIN || value === Realm.APP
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
 * 载体能力（只描述技术上能做什么，不描述它服务哪个 realm）。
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

/**
 * 载体静态允许域上限（安全天花板）：策略行 / env 只能收窄，不能扩大。
 * admin-web 与 admin-desktop 都同时支持 admin + app（双域启用）。
 */
export const CARRIER_REALM_CEILING: Readonly<
  Record<IWalnutAdminClientType, readonly IWalnutAdminRealm[]>
> = Object.freeze({
  [ClientType.ADMIN_WEB]: Object.freeze([Realm.ADMIN, Realm.APP]),
  [ClientType.ADMIN_DESKTOP]: Object.freeze([Realm.ADMIN, Realm.APP]),
  [ClientType.MINIAPP]: Object.freeze([Realm.ADMIN, Realm.APP]),
  [ClientType.MOBILE_APP]: Object.freeze([Realm.ADMIN, Realm.APP]),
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

/** realm 策略失败语义：strict = 读失败按最严；floor = 读失败按域安全下限（不默认放行） */
export const RealmPolicyFailureMode = {
  STRICT: 'strict',
  FLOOR: 'floor',
} as const

export type IWalnutAdminRealmPolicyFailureMode = ValueOf<typeof RealmPolicyFailureMode>

/** realm 安全下限（账号域决定义务，载体只决定传输能力） */
export interface IWalnutAdminRealmSecurityFloor {
  requireDevice: boolean
  requireSign: boolean
  requireMfa: boolean
}

/** realm 声明（静态默认 / 安全下限；运行时行策略不能突破） */
export interface IWalnutAdminRealmPolicy {
  realm: IWalnutAdminRealm
  securityFloor: IWalnutAdminRealmSecurityFloor
  /** 未绑定 MFA 的用户是否被 MFA guard 拦（替代 realm === APP && !browser 特判） */
  mfaSetupRequired: boolean
  /** 当策略 requireMfa=false 时，visitor-only 是否豁免（requireMfa=true 时绝不豁免） */
  visitorMfaExempt: boolean
  /**
   * 策略读取失败时的语义（未知值按 strict）。MFA 是独立安全底线：任何 realm
   * （含 app floor）读失败都必须要求 MFA；floor 只影响 Sign / Device 等非 MFA 义务。
   */
  policyFailureMode: IWalnutAdminRealmPolicyFailureMode
  /** 默认绝对会话上限（秒） */
  defaultSessionTtlSeconds: number
  /** 默认角色引用（仅声明；实际角色解析由 identity / seed 负责） */
  defaultRoleKey: string
}

export const REALM_POLICY: Readonly<Record<IWalnutAdminRealm, IWalnutAdminRealmPolicy>> =
  Object.freeze({
    [Realm.ADMIN]: Object.freeze({
      realm: Realm.ADMIN,
      securityFloor: Object.freeze({
        requireDevice: true,
        requireSign: true,
        requireMfa: true,
      }),
      mfaSetupRequired: true,
      visitorMfaExempt: true,
      policyFailureMode: RealmPolicyFailureMode.STRICT,
      defaultSessionTtlSeconds: 7 * 24 * 60 * 60,
      defaultRoleKey: 'defaultRole',
    }),
    [Realm.APP]: Object.freeze({
      realm: Realm.APP,
      securityFloor: Object.freeze({
        requireDevice: true,
        requireSign: true,
        requireMfa: false,
      }),
      mfaSetupRequired: false,
      visitorMfaExempt: true,
      policyFailureMode: RealmPolicyFailureMode.FLOOR,
      defaultSessionTtlSeconds: 30 * 24 * 60 * 60,
      defaultRoleKey: 'app-user',
    }),
  })

/** 通道级注册策略；`defaultRealm=null` 表示该通道不提供自助注册 */
export interface IWalnutAdminChannelRegistrationPolicy {
  allowedRealms: readonly IWalnutAdminRealm[]
  defaultRealm: IWalnutAdminRealm | null
}

/** 登录通道静态策略（允许域 / 允许载体 / 所需载体能力 / 注册） */
export interface IWalnutAdminLoginChannelPolicy {
  channel: IWalnutAdminLoginChannel
  allowedRealms: readonly IWalnutAdminRealm[]
  /** null = 不按端类型收窄（仍受载体能力与静态上限约束） */
  allowedClientTypes: readonly IWalnutAdminClientType[] | null
  requiredCarrierCapabilities: readonly IWalnutAdminCarrierCapabilityKey[]
  registration: IWalnutAdminChannelRegistrationPolicy
}

const NO_REGISTRATION: IWalnutAdminChannelRegistrationPolicy = Object.freeze({
  allowedRealms: Object.freeze([]),
  defaultRealm: null,
})

const APP_REGISTRATION: IWalnutAdminChannelRegistrationPolicy = Object.freeze({
  allowedRealms: Object.freeze([Realm.APP]),
  defaultRealm: Realm.APP,
})

/**
 * 登录通道策略（§2.3 目标矩阵，所有者确认）：
 * OTP / OPAQUE / QR 双域；OAuth admin；WeChat app。
 * 历史 app-password 通道已移除，不在本矩阵内。
 */
export const LOGIN_CHANNEL_POLICY: Readonly<
  Record<IWalnutAdminLoginChannel, IWalnutAdminLoginChannelPolicy>
> = Object.freeze({
  [LoginChannel.OTP]: Object.freeze({
    channel: LoginChannel.OTP,
    allowedRealms: Object.freeze([Realm.ADMIN, Realm.APP]),
    allowedClientTypes: null,
    requiredCarrierCapabilities: Object.freeze([]),
    registration: APP_REGISTRATION,
  }),
  [LoginChannel.OPAQUE]: Object.freeze({
    channel: LoginChannel.OPAQUE,
    allowedRealms: Object.freeze([Realm.ADMIN, Realm.APP]),
    allowedClientTypes: null,
    requiredCarrierCapabilities: Object.freeze(['opaqueClient'] as const),
    registration: NO_REGISTRATION,
  }),
  [LoginChannel.WECHAT]: Object.freeze({
    channel: LoginChannel.WECHAT,
    allowedRealms: Object.freeze([Realm.APP]),
    allowedClientTypes: Object.freeze([ClientType.MINIAPP]),
    requiredCarrierCapabilities: Object.freeze([]),
    registration: APP_REGISTRATION,
  }),
  [LoginChannel.OAUTH]: Object.freeze({
    channel: LoginChannel.OAUTH,
    allowedRealms: Object.freeze([Realm.ADMIN]),
    allowedClientTypes: Object.freeze([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP]),
    requiredCarrierCapabilities: Object.freeze([]),
    registration: NO_REGISTRATION,
  }),
  [LoginChannel.QR]: Object.freeze({
    channel: LoginChannel.QR,
    allowedRealms: Object.freeze([Realm.ADMIN, Realm.APP]),
    allowedClientTypes: null,
    requiredCarrierCapabilities: Object.freeze(['qrConfirmUi'] as const),
    registration: NO_REGISTRATION,
  }),
})

/**
 * 兼容视图：通道允许账号域（由 LOGIN_CHANNEL_POLICY 派生）。
 * 新决策代码应消费 LOGIN_CHANNEL_POLICY；本常量保留给既有调用面 / 测试。
 */
export const LOGIN_CHANNEL_ALLOWED_REALMS: Readonly<
  Record<IWalnutAdminLoginChannel, readonly IWalnutAdminRealm[]>
> = Object.freeze(
  Object.fromEntries(
    Object.values(LoginChannel).map((channel) => [
      channel,
      LOGIN_CHANNEL_POLICY[channel].allowedRealms,
    ]),
  ) as Record<IWalnutAdminLoginChannel, readonly IWalnutAdminRealm[]>,
)

/** 公共自助注册策略：所有载体 / 默认通道的新账号一律落 app 域 */
export interface IWalnutAdminRegistrationPolicy {
  allowedRealms: readonly IWalnutAdminRealm[]
  defaultRealm: IWalnutAdminRealm
  /** admin 不再经共享登录入口自动建号 */
  adminSelfSignup: false
}

export const REGISTRATION_POLICY: IWalnutAdminRegistrationPolicy = Object.freeze({
  allowedRealms: Object.freeze([Realm.APP]),
  defaultRealm: Realm.APP,
  adminSelfSignup: false,
})

/** 通道当前是否被载体形态 / 能力支持（不含 realm 维度；默认拒绝未知输入） */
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

/** 通道静态矩阵是否允许该 realm（与载体无关） */
export function isChannelAllowedForRealm(
  realm: IWalnutAdminRealm,
  channel: IWalnutAdminLoginChannel,
): boolean {
  if (!isWalnutAdminRealm(realm) || !isWalnutAdminLoginChannel(channel)) {
    return false
  }

  return LOGIN_CHANNEL_POLICY[channel].allowedRealms.includes(realm)
}

/** 该 `(realm, clientType)` 默认允许的登录通道（策略行 NULL 时的继承值） */
export function getDefaultAllowedLoginChannels(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminLoginChannel[] {
  if (!isWalnutAdminRealm(realm) || !isWalnutAdminClientType(clientType)) {
    return Object.freeze([])
  }

  return Object.freeze(
    (Object.values(LoginChannel) as IWalnutAdminLoginChannel[]).filter(
      (channel) =>
        isChannelAllowedForRealm(realm, channel) && isChannelAllowedOnCarrier(clientType, channel),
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
 * - NULL / undefined（继承）→ 该 (realm, clientType) 的静态默认通道；
 * - 非法值 → 同样回落默认（由 service 记 invalid source）；
 * - 显式数组 → 与静态默认交集（策略行只能收窄，空数组 = 禁用全部通道）。
 */
export function resolveAllowedLoginChannelsForClient(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
  rowValue: readonly IWalnutAdminLoginChannel[] | null | undefined,
): readonly IWalnutAdminLoginChannel[] {
  if (!isWalnutAdminRealm(realm) || !isWalnutAdminClientType(clientType)) {
    return Object.freeze([])
  }

  const defaults = getDefaultAllowedLoginChannels(realm, clientType)

  if (rowValue === null || rowValue === undefined || !isValidAllowedLoginChannels(rowValue)) {
    return defaults
  }

  if (rowValue.length === 0) {
    return Object.freeze([])
  }

  return Object.freeze(defaults.filter((channel) => rowValue.includes(channel)))
}

/** 通道注册策略当前是否允许注册到目标 realm（静态 + 开关；不含端策略） */
export interface IWalnutAdminRegistrationPolicyDecision {
  allow: boolean
  targetRealm: IWalnutAdminRealm | null
  reason:
    | 'allowed'
    | 'invalid_input'
    | 'signup_disabled'
    | 'channel_not_registrable'
    | 'target_not_allowed'
}

export function resolveChannelRegistration(input: {
  channel: IWalnutAdminLoginChannel
  clientType: IWalnutAdminClientType
  newUserSignup: boolean
}): IWalnutAdminRegistrationPolicyDecision {
  const { channel, clientType, newUserSignup } = input

  if (!isWalnutAdminLoginChannel(channel) || !isWalnutAdminClientType(clientType)) {
    return { allow: false, targetRealm: null, reason: 'invalid_input' }
  }

  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return { allow: false, targetRealm: null, reason: 'channel_not_registrable' }
  }

  const channelPolicy = LOGIN_CHANNEL_POLICY[channel]
  const targetRealm = channelPolicy.registration.defaultRealm

  if (targetRealm === null) {
    return { allow: false, targetRealm: null, reason: 'channel_not_registrable' }
  }

  if (!channelPolicy.registration.allowedRealms.includes(targetRealm)) {
    return { allow: false, targetRealm, reason: 'target_not_allowed' }
  }

  if (!REGISTRATION_POLICY.allowedRealms.includes(targetRealm)) {
    return { allow: false, targetRealm, reason: 'target_not_allowed' }
  }

  if (!CARRIER_REALM_CEILING[clientType].includes(targetRealm)) {
    return { allow: false, targetRealm, reason: 'target_not_allowed' }
  }

  if (!channelPolicy.allowedRealms.includes(targetRealm)) {
    return { allow: false, targetRealm, reason: 'target_not_allowed' }
  }

  if (!newUserSignup) {
    return { allow: false, targetRealm, reason: 'signup_disabled' }
  }

  return { allow: true, targetRealm, reason: 'allowed' }
}

/** QR 确认矩阵：票目标（neutral = 中立票）× 确认端账号域（严格同域） */
export type IWalnutAdminQrTargetRealm = IWalnutAdminRealm | 'neutral'

export const QR_CONFIRM_MATRIX: Readonly<
  Record<IWalnutAdminQrTargetRealm, Readonly<Record<IWalnutAdminRealm, boolean>>>
> = Object.freeze({
  [Realm.ADMIN]: Object.freeze({ [Realm.ADMIN]: true, [Realm.APP]: false }),
  [Realm.APP]: Object.freeze({ [Realm.ADMIN]: false, [Realm.APP]: true }),
  neutral: Object.freeze({ [Realm.ADMIN]: true, [Realm.APP]: true }),
})

export type IWalnutAdminQrConfirmReason =
  | 'allowed'
  | 'invalid_input'
  | 'carrier_unsupported'
  | 'target_not_allowed'
  | 'realm_not_allowed'
  | 'realm_mismatch'

export interface IWalnutAdminQrConfirmDecision {
  allow: boolean
  reason: IWalnutAdminQrConfirmReason
}

/**
 * QR 确认纯规则：确认端必须具备 `qrConfirmUi`；target 非空须等于确认端域，
 * target 为 null（中立票）须落在 allowedRealms；未登记 / 非法输入默认拒绝。
 */
export function resolveQrConfirmation(input: {
  targetRealm: IWalnutAdminRealm | null
  allowedRealms: readonly IWalnutAdminRealm[]
  confirmerRealm: IWalnutAdminRealm
  confirmerClientType: IWalnutAdminClientType
}): IWalnutAdminQrConfirmDecision {
  const { targetRealm, allowedRealms, confirmerRealm, confirmerClientType } = input

  if (
    !isWalnutAdminClientType(confirmerClientType) ||
    !isWalnutAdminRealm(confirmerRealm) ||
    (targetRealm !== null && !isWalnutAdminRealm(targetRealm)) ||
    !Array.isArray(allowedRealms) ||
    allowedRealms.length === 0 ||
    allowedRealms.some((realm) => !isWalnutAdminRealm(realm))
  ) {
    return { allow: false, reason: 'invalid_input' }
  }

  if (!carrierSupportsCapability(confirmerClientType, 'qrConfirmUi')) {
    return { allow: false, reason: 'carrier_unsupported' }
  }

  if (targetRealm !== null && !allowedRealms.includes(targetRealm)) {
    return { allow: false, reason: 'target_not_allowed' }
  }

  if (targetRealm !== null && confirmerRealm !== targetRealm) {
    return { allow: false, reason: 'realm_mismatch' }
  }

  if (!allowedRealms.includes(confirmerRealm)) {
    return { allow: false, reason: 'realm_not_allowed' }
  }

  const matrixKey: IWalnutAdminQrTargetRealm = targetRealm ?? 'neutral'

  if (QR_CONFIRM_MATRIX[matrixKey][confirmerRealm] !== true) {
    return { allow: false, reason: 'realm_mismatch' }
  }

  return { allow: true, reason: 'allowed' }
}

export type IWalnutAdminRealmGate = 'carrier' | 'channel'

/**
 * 载体 / 通道与账号域不匹配（纯函数拒绝信号）。
 * server 登录入口据此翻译成既有 40137，前端不消费该错误。
 */
export class WalnutAdminRealmNotAllowedError extends Error {
  readonly gate: IWalnutAdminRealmGate
  readonly realm: IWalnutAdminRealm
  readonly clientType?: IWalnutAdminClientType
  readonly channel?: IWalnutAdminLoginChannel

  constructor(
    gate: IWalnutAdminRealmGate,
    realm: IWalnutAdminRealm,
    detail: { clientType?: IWalnutAdminClientType; channel?: IWalnutAdminLoginChannel },
  ) {
    super(
      gate === 'carrier'
        ? `realm '${realm}' is not allowed on clientType '${detail.clientType ?? 'unknown'}'`
        : `realm '${realm}' is not allowed on login channel '${detail.channel ?? 'unknown'}'`,
    )
    this.name = 'WalnutAdminRealmNotAllowedError'
    this.gate = gate
    this.realm = realm
    this.clientType = detail.clientType
    this.channel = detail.channel
  }
}

/**
 * 断言载体静态上限允许承载该账号域（默认拒绝未知载体 / realm）。
 * realm 本身来自 `user.realm`，不是从 clientType 推导。
 */
export function assertCarrierAllowsRealm(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): void {
  if (!isWalnutAdminRealm(realm) || !isWalnutAdminClientType(clientType)) {
    throw new WalnutAdminRealmNotAllowedError('carrier', realm, { clientType })
  }

  if (!CARRIER_REALM_CEILING[clientType].includes(realm)) {
    throw new WalnutAdminRealmNotAllowedError('carrier', realm, { clientType })
  }
}

/** 断言登录通道与载体静态声明允许服务该账号域（默认拒绝未知通道 / 载体能力不足） */
export function assertChannelAllowsRealm(
  realm: IWalnutAdminRealm,
  channel: IWalnutAdminLoginChannel,
  clientType?: IWalnutAdminClientType,
): void {
  if (
    !isWalnutAdminRealm(realm) ||
    !isWalnutAdminLoginChannel(channel) ||
    !isChannelAllowedForRealm(realm, channel) ||
    (clientType !== undefined && !isChannelAllowedOnCarrier(clientType, channel))
  ) {
    throw new WalnutAdminRealmNotAllowedError('channel', realm, { channel })
  }
}
