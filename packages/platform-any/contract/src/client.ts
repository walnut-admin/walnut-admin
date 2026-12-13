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

/**
 * @deprecated K7a 起 realm 权威是账号 `user.realm`：只允许注册默认 / 历史解释 / 测试，
 * 不得进入新的登录、会话、刷新、数据权限决策链。允许使用点由
 * `realm-authority.drift.spec.ts` 登记，K7b 收紧。
 */
export function getRealmByClientType(clientType: IWalnutAdminClientType): IWalnutAdminRealm {
  return CLIENT_TYPE_REALM_MAP[clientType] ?? DefaultRealm
}

/** RT 交付通道：cookie = HttpOnly；body = 原生端从响应体拿 jti */
export type IWalnutAdminRefreshTokenTransport = 'cookie' | 'body'

/**
 * 载体画像（K7a）：描述一个 clientType **如何承载登录会话**，不描述它是谁。
 *
 * `allowedRealms` 是载体能承载的账号域；K7a 保持历史单域（admin 端只承载 admin、
 * app 端只承载 app），K7b 才放开跨域。`registrationRealm` 是该载体新账号的默认域。
 */
export interface IWalnutAdminClientProfile {
  clientType: IWalnutAdminClientType
  refreshToken: IWalnutAdminRefreshTokenTransport
  /** 人机验证载体：只有浏览器 admin-web 是 `cap-js`，其余无 */
  cap: 'cap-js' | null
  /** 请求签名通道：浏览器 anonymous；原生端 per-session signKey */
  sign: 'browser' | 'session'
  /** 是否支持 MFA verify（仅 admin realm 的端） */
  mfaVerify: boolean
  /** 是否可作为 QR 扫码确认端（仅 admin realm 的端） */
  qrConfirm: boolean
  /** 该载体允许承载的账号域 */
  allowedRealms: readonly IWalnutAdminRealm[]
  /** 从该载体注册的新账号默认账号域 */
  registrationRealm: IWalnutAdminRealm
}

function freezeProfile(profile: IWalnutAdminClientProfile): IWalnutAdminClientProfile {
  return Object.freeze({
    ...profile,
    allowedRealms: Object.freeze([...profile.allowedRealms]),
  })
}

/** 五端载体画像（唯一真源；server 与前端共用） */
export const CLIENT_PROFILES: Readonly<Record<IWalnutAdminClientType, IWalnutAdminClientProfile>> =
  Object.freeze({
    [ClientType.ADMIN_WEB]: freezeProfile({
      clientType: ClientType.ADMIN_WEB,
      refreshToken: 'cookie',
      cap: 'cap-js',
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN],
      registrationRealm: Realm.ADMIN,
    }),
    [ClientType.ADMIN_DESKTOP]: freezeProfile({
      clientType: ClientType.ADMIN_DESKTOP,
      refreshToken: 'cookie',
      cap: null,
      sign: 'browser',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN],
      registrationRealm: Realm.ADMIN,
    }),
    [ClientType.ADMIN_MOBILE]: freezeProfile({
      clientType: ClientType.ADMIN_MOBILE,
      refreshToken: 'body',
      cap: null,
      sign: 'session',
      mfaVerify: true,
      qrConfirm: true,
      allowedRealms: [Realm.ADMIN],
      registrationRealm: Realm.ADMIN,
    }),
    [ClientType.MINIAPP]: freezeProfile({
      clientType: ClientType.MINIAPP,
      refreshToken: 'body',
      cap: null,
      sign: 'session',
      mfaVerify: false,
      qrConfirm: false,
      allowedRealms: [Realm.APP],
      registrationRealm: Realm.APP,
    }),
    [ClientType.MOBILE_APP]: freezeProfile({
      clientType: ClientType.MOBILE_APP,
      refreshToken: 'body',
      cap: null,
      sign: 'session',
      mfaVerify: false,
      qrConfirm: false,
      allowedRealms: [Realm.APP],
      registrationRealm: Realm.APP,
    }),
  })

/** 取载体画像；非法端按默认端（admin-web）处理，与 getRealmByClientType 的回退口径一致 */
export function getClientProfile(clientType: IWalnutAdminClientType): IWalnutAdminClientProfile {
  return CLIENT_PROFILES[clientType] ?? CLIENT_PROFILES[DefaultClientType]
}

/** 该载体注册新账号时的默认账号域（注册默认值的唯一来源） */
export function getRegistrationRealm(clientType: IWalnutAdminClientType): IWalnutAdminRealm {
  return getClientProfile(clientType).registrationRealm
}

/** 登录通道（与 clientType 正交：同一个通道可以被多个载体使用） */
export const LoginChannel = {
  OTP: 'otp',
  OPAQUE: 'opaque',
  APP_PASSWORD: 'app-password',
  WECHAT: 'wechat',
  OAUTH: 'oauth',
  QR: 'qr',
} as const

export type IWalnutAdminLoginChannel = ValueOf<typeof LoginChannel>

/**
 * 登录通道允许的账号域（K7a 现状）：
 * OTP 双域；OPAQUE / OAuth / QR 只服务 admin；app-password / wechat 只服务 app。
 */
export const LOGIN_CHANNEL_ALLOWED_REALMS: Readonly<
  Record<IWalnutAdminLoginChannel, readonly IWalnutAdminRealm[]>
> = Object.freeze({
  [LoginChannel.OTP]: Object.freeze([Realm.ADMIN, Realm.APP]),
  [LoginChannel.OPAQUE]: Object.freeze([Realm.ADMIN]),
  [LoginChannel.APP_PASSWORD]: Object.freeze([Realm.APP]),
  [LoginChannel.WECHAT]: Object.freeze([Realm.APP]),
  [LoginChannel.OAUTH]: Object.freeze([Realm.ADMIN]),
  [LoginChannel.QR]: Object.freeze([Realm.ADMIN]),
})

export type IWalnutAdminRealmGate = 'carrier' | 'channel'

/**
 * 载体 / 通道与账号域不匹配（K7a 的纯函数拒绝信号）。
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
 * 断言载体允许承载该账号域。
 *
 * 调用点只应在**登录身份解析 / 会话签发纵深**；realm 本身来自 `user.realm`，
 * 不是从 clientType 推导（K7a）。
 */
export function assertCarrierAllowsRealm(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): void {
  if (!getClientProfile(clientType).allowedRealms.includes(realm)) {
    throw new WalnutAdminRealmNotAllowedError('carrier', realm, { clientType })
  }
}

/** 断言登录通道允许服务该账号域（通道矩阵，与载体正交） */
export function assertChannelAllowsRealm(
  realm: IWalnutAdminRealm,
  channel: IWalnutAdminLoginChannel,
): void {
  if (!LOGIN_CHANNEL_ALLOWED_REALMS[channel].includes(realm)) {
    throw new WalnutAdminRealmNotAllowedError('channel', realm, { channel })
  }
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

/**
 * realm 安全下限（K7b）：**账号域**决定义务，载体只决定传输能力。
 *
 * - admin 域在原生载体（admin-mobile / miniapp / mobile-app）上必须 MFA + device + sign；
 *   浏览器 admin-web / admin-desktop 保持既有档位（浏览器本身已有 MFA setup 闸门 /
 *   独立桌面信任边界），因此下限只对非浏览器载体生效。
 * - app 域保持既有基线：device + sign 是首方原生端的传输能力，不新增 MFA。
 * - CAP 不在 floor 里：只有载体本身具备 cap.js 通道时才要求（见 `createDefaultClientPolicy`
 *   与 `AuthPolicyService.evaluateCap` 的等价门禁）。
 */
export interface IWalnutAdminRealmSecurityFloor {
  requireDevice: boolean
  requireSign: boolean
  requireMfa: boolean
}

export const REALM_SECURITY_FLOOR: Readonly<
  Record<IWalnutAdminRealm, IWalnutAdminRealmSecurityFloor>
> = Object.freeze({
  [Realm.ADMIN]: Object.freeze({ requireDevice: true, requireSign: true, requireMfa: true }),
  [Realm.APP]: Object.freeze({ requireDevice: true, requireSign: true, requireMfa: false }),
})

/**
 * 内置默认策略（DB / env 都未配置时使用；与 migration 初始行同源）。
 * K7b 起显式接收账号 realm：同一 clientType 在 admin / app 域下默认档位不同，
 * 不再由 clientType 推导 realm。
 */
export function createDefaultClientPolicy(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): IWalnutAdminClientPolicy {
  const floor = REALM_SECURITY_FLOOR[realm]
  const native = !isBrowserClientType(clientType)
  /**
   * CAP 由载体能力决定：只有带 cap.js 通道的载体（当前仅 admin-web）默认要求。
   * admin-desktop / 原生端没有 cap 通道，默认不要求；admin 原生登录的等价门禁
   * 由 `auth-admission-overrides.ts` 的短期限例外表达，不是「按 app 档位免 CAP」。
   */
  const requireCap = getClientProfile(clientType).cap === 'cap-js'
  const requireMfa = native ? floor.requireMfa : false

  /**
   * `admin-mobile` 是**显式档位**：手机 APP 的会话比 web / desktop 更紧（每用户 3 个），
   * 且同端新登录替换旧会话而不是 40109。K7c 随载体一起移除。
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
      requireDevice: floor.requireDevice,
      requireSign: floor.requireSign,
      requireCap,
      requireMfa,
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
    requireDevice: floor.requireDevice,
    //首方原生端用设备证明 + 简化签名，不降级为无签名
    requireSign: floor.requireSign,
    requireCap,
    requireMfa,
    status: true,
  }
}
