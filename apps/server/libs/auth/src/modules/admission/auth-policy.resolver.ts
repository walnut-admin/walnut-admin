import type {
  IWalnutAdminAuthCapabilities,
  IWalnutAdminAuthCapabilitiesOAuthProviders,
  IWalnutAdminCarrierCapabilities,
  IWalnutAdminClientPolicy,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminQrConfirmDecision,
  IWalnutAdminSignupDefaultRoleKey,
} from '@walnut/contract'
import {
  carrierSupportsCap,
  carrierSupportsCapability,
  getCarrierCapabilities,
  getDefaultAllowedLoginChannels,
  isChannelAllowedOnCarrier,
  isWalnutAdminClientType,
  isWalnutAdminLoginChannel,
  resolveAllowedLoginChannelsForClient,
  resolveChannelRegistration,
  resolveQrConfirmation,
} from '@walnut/contract'

/**
 * auth 策略纯函数解析层：零 Nest / DB / Redis 依赖，默认拒绝未知输入；策略行只能
 * 收窄静态上限，读失败一律 fail-closed。账号是可跨端使用的全局模型，策略键只有
 * clientType 一维。
 */

export type IWalnutAdminAuthResolverReason =
  | 'allowed'
  | 'invalid_input'
  | 'channel_not_allowed'
  | 'carrier_unsupported'
  | 'policy_disabled'
  | 'policy_read_failed'
  | 'signup_disabled'
  | 'channel_not_registrable'

/** 策略事实的最小输入面（不依赖实体 / service 类型） */
export interface IWalnutAdminAuthResolverPolicySnapshot {
  status: boolean
  allowedLoginChannels: readonly IWalnutAdminLoginChannel[]
  requireDevice: boolean
  requireSign: boolean
  requireCap: boolean
  requireMfa: boolean
  requireMfaSetup: boolean
}

export interface IWalnutAdminAuthResolverPolicyInput {
  /** 未装配 / 读取异常时传 null，由 fail-closed 决定最严 */
  policy: IWalnutAdminAuthResolverPolicySnapshot | null
  readFailed?: boolean
}

/** 从 IWalnutAdminClientPolicy 收窄出解析器输入 */
export function toPolicySnapshot(
  policy: Pick<
    IWalnutAdminClientPolicy,
    | 'status'
    | 'allowedLoginChannels'
    | 'requireDevice'
    | 'requireSign'
    | 'requireCap'
    | 'requireMfa'
    | 'requireMfaSetup'
  >,
): IWalnutAdminAuthResolverPolicySnapshot {
  return {
    status: policy.status,
    allowedLoginChannels: policy.allowedLoginChannels,
    requireDevice: policy.requireDevice,
    requireSign: policy.requireSign,
    requireCap: policy.requireCap,
    requireMfa: policy.requireMfa,
    requireMfaSetup: policy.requireMfaSetup,
  }
}

export function isValidAuthPolicySnapshot(
  value: unknown,
): value is IWalnutAdminAuthResolverPolicySnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as Record<string, unknown>
  if (typeof snapshot.status !== 'boolean') return false
  if (
    snapshot.allowedLoginChannels !== undefined &&
    !Array.isArray(snapshot.allowedLoginChannels)
  ) {
    return false
  }
  return true
}

/** 单个布尔字段：缺失时保守回落（实际 service 恒给全量生效值） */
function snapshotBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** 策略生效通道：缺失 / 非法时回落到该 clientType 的静态默认通道 */
function snapshotChannels(
  value: readonly IWalnutAdminLoginChannel[] | undefined,
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminLoginChannel[] {
  if (!Array.isArray(value)) return getDefaultAllowedLoginChannels(clientType)
  return resolveAllowedLoginChannelsForClient(clientType, value)
}

function snapshotMfaRequired(snapshot: IWalnutAdminAuthResolverPolicySnapshot): boolean {
  return snapshotBoolean(snapshot.requireMfa, true)
}

function snapshotMfaSetupRequired(snapshot: IWalnutAdminAuthResolverPolicySnapshot): boolean {
  return snapshotBoolean(snapshot.requireMfaSetup, true)
}

function snapshotObligationRequired(
  snapshot: IWalnutAdminAuthResolverPolicySnapshot,
  clientType: IWalnutAdminClientType,
  occurrence: IWalnutAdminAuthObligationKind,
): boolean {
  if (occurrence === 'cap') {
    return snapshotBoolean(
      snapshot.requireCap,
      isWalnutAdminClientType(clientType) ? carrierSupportsCap(clientType) : true,
    )
  }
  if (occurrence === 'sign') return snapshotBoolean(snapshot.requireSign, true)
  return snapshotBoolean(snapshot.requireDevice, true)
}

/* ─────────────────────────── 登录入口 ─────────────────────────── */

export interface IWalnutAdminAuthLoginEntryDecision {
  allow: boolean
  reason: IWalnutAdminAuthResolverReason
  /** 入口拒绝统一归 40122（通道 / 载体 / 策略） */
  code?: 40122
  gate?: 'channel' | 'policy'
}

/**
 * 登录入口决策：载体与通道能力放行后，再按该 clientType 的策略行 status 与
 * allowed_login_channels 收窄；读取失败 fail-closed。
 * 通道差异：OTP / OPAQUE / QR 全端、OAuth 仅 Web / Desktop、WeChat 仅小程序。
 */
export function resolveLoginEntry(input: {
  clientType: IWalnutAdminClientType
  channel: IWalnutAdminLoginChannel
  policy?: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthLoginEntryDecision {
  const { clientType, channel, policy } = input

  if (!isWalnutAdminClientType(clientType)) {
    return { allow: false, reason: 'invalid_input', code: 40122, gate: 'channel' }
  }

  if (!isWalnutAdminLoginChannel(channel)) {
    return { allow: false, reason: 'channel_not_allowed', code: 40122, gate: 'channel' }
  }

  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return { allow: false, reason: 'carrier_unsupported', code: 40122, gate: 'channel' }
  }

  if (policy !== undefined && policy !== null) {
    if (policy.readFailed === true || policy.policy === null) {
      return { allow: false, reason: 'policy_read_failed', code: 40122, gate: 'policy' }
    }

    const snapshot = policy.policy

    if (!isValidAuthPolicySnapshot(snapshot)) {
      return { allow: false, reason: 'policy_read_failed', code: 40122, gate: 'policy' }
    }

    if (!snapshot.status) {
      return { allow: false, reason: 'policy_disabled', code: 40122, gate: 'policy' }
    }

    const effectiveChannels = snapshotChannels(snapshot.allowedLoginChannels, clientType)

    if (!effectiveChannels.includes(channel)) {
      return { allow: false, reason: 'policy_disabled', code: 40122, gate: 'policy' }
    }
  }

  return { allow: true, reason: 'allowed' }
}

/* ─────────────────────────── 注册 ─────────────────────────── */

export interface IWalnutAdminAuthRegistrationDecision {
  allow: boolean
  /** 自助注册统一授予的最低权限角色 key；不可用时为 null */
  defaultRoleKey: IWalnutAdminSignupDefaultRoleKey | null
  reason: IWalnutAdminAuthResolverReason
  code?: 40108 | 40122
}

/**
 * 注册决策（纯函数）：公共自助注册统一授予最低权限角色，管理端建号不走此路径。
 * 策略读取失败返回 40122（policy_read_failed）；其余拒绝为 40108（signup banned）。
 */
export function resolveRegistration(input: {
  channel: IWalnutAdminLoginChannel
  clientType: IWalnutAdminClientType
  newUserSignup: boolean
  /** 保留事实字段：管理端建号不经自助注册，绝不据此创建管理角色 */
  adminSignup?: boolean
  policy?: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthRegistrationDecision {
  const { channel, clientType, newUserSignup, policy } = input

  if (!isWalnutAdminLoginChannel(channel) || !isWalnutAdminClientType(clientType)) {
    return { allow: false, defaultRoleKey: null, reason: 'invalid_input', code: 40108 }
  }

  const staticDecision = resolveChannelRegistration({ channel, clientType, newUserSignup })

  if (!staticDecision.allow) {
    return {
      allow: false,
      defaultRoleKey: staticDecision.defaultRoleKey,
      reason: staticDecision.reason,
      code: 40108,
    }
  }

  const defaultRoleKey = staticDecision.defaultRoleKey

  if (defaultRoleKey === null) {
    return { allow: false, defaultRoleKey: null, reason: 'signup_disabled', code: 40108 }
  }

  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return { allow: false, defaultRoleKey, reason: 'carrier_unsupported', code: 40108 }
  }

  if (policy !== undefined && policy !== null) {
    if (policy.readFailed === true || policy.policy === null) {
      return { allow: false, defaultRoleKey, reason: 'policy_read_failed', code: 40122 }
    }

    const snapshot = policy.policy

    if (!isValidAuthPolicySnapshot(snapshot)) {
      return { allow: false, defaultRoleKey, reason: 'policy_read_failed', code: 40122 }
    }

    if (!snapshot.status) {
      return { allow: false, defaultRoleKey, reason: 'policy_disabled', code: 40122 }
    }

    const effectiveChannels = snapshotChannels(snapshot.allowedLoginChannels, clientType)

    if (!effectiveChannels.includes(channel)) {
      return { allow: false, defaultRoleKey, reason: 'policy_disabled', code: 40122 }
    }
  }

  return { allow: true, defaultRoleKey, reason: 'allowed' }
}

/* ─────────────────────────── QR 确认 ─────────────────────────── */

/** QR 确认规则（复用 contract 纯规则；确认端必须具备 qrConfirmUi，任何已认证账号均可确认） */
export function resolveQrConfirmationDecision(input: {
  confirmerClientType: IWalnutAdminClientType
}): IWalnutAdminQrConfirmDecision {
  return resolveQrConfirmation(input)
}

/* ─────────────────────────── MFA ─────────────────────────── */

export interface IWalnutAdminAuthMfaResolverDecision {
  requireMfa: boolean
  requireMfaSetup: boolean
  policyUnavailable: boolean
  policyDisabled: boolean
}

/**
 * AT `mfaSetupRequired` UX 提示：端策略字段 OR requireMfa，决定登录后是否先引导 MFA；
 * 仅提示、不是授权判据——真正拒绝由 `WalnutAdminGuardMFA` 按实时策略执行。
 */
export function resolveMfaSetupRequiredByPolicy(policy: {
  requireMfa: boolean
  requireMfaSetup: boolean
}): boolean {
  return policy.requireMfa === true || policy.requireMfaSetup === true
}

/**
 * MFA 义务：有效角色集合中任一 require_mfa=true 或端策略 requireMfa=true → 要求 MFA；
 * 角色要求由调用方从全量启用绑定角色计算（`null` = 读取失败）。策略不可用 / 停用 /
 * 角色读取失败一律 fail-closed（要求 MFA + setup）。
 */
export function resolveMfaDecision(input: {
  clientType: IWalnutAdminClientType
  roleRequiresMfa: boolean | null
  policy: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthMfaResolverDecision {
  const { clientType, roleRequiresMfa, policy } = input
  const validClientType = isWalnutAdminClientType(clientType)
  const snapshot = policy?.policy ?? null
  const policyUnavailable =
    policy === null ||
    policy.readFailed === true ||
    snapshot === null ||
    !isValidAuthPolicySnapshot(snapshot)
  const policyDisabled = !policyUnavailable && snapshot !== null && !snapshot.status

  if (!validClientType || policyUnavailable || policyDisabled || roleRequiresMfa === null) {
    return { requireMfa: true, requireMfaSetup: true, policyUnavailable, policyDisabled }
  }

  const requireMfa = snapshotMfaRequired(snapshot) || roleRequiresMfa
  const requireMfaSetup = snapshotMfaSetupRequired(snapshot) || requireMfa

  return { requireMfa, requireMfaSetup, policyUnavailable, policyDisabled }
}

/* ─────────────────────────── CAP / Sign / Device 义务 ─────────────────────────── */

export type IWalnutAdminAuthObligationKind = 'cap' | 'sign' | 'device'

export interface IWalnutAdminAuthObligationResolverResult {
  required: boolean
  source: 'client-policy' | 'policy-failure'
  reason: 'allowed' | 'policy_disabled' | 'policy_read_failed'
  policyDisabled: boolean
  policyUnavailable: boolean
}

/**
 * 通用义务解析（Sign / Device / CAP 的 client-policy 段）：
 * - 策略不可用 / readFailed → 恒 fail-closed 要求义务；
 * - status=false → 仍要求（与既有 CAP/Device/Sign 口径一致）；
 * - status=true → 读字段 requireSign / requireDevice / requireCap。
 */
export function resolveObligationDecision(input: {
  clientType: IWalnutAdminClientType
  occurrence: IWalnutAdminAuthObligationKind
  policy: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthObligationResolverResult {
  const { clientType, occurrence, policy } = input

  if (!isWalnutAdminClientType(clientType)) {
    return {
      required: true,
      source: 'policy-failure',
      reason: 'policy_read_failed',
      policyDisabled: false,
      policyUnavailable: true,
    }
  }

  const snapshot = policy?.policy ?? null
  const policyUnavailable =
    policy === null ||
    policy.readFailed === true ||
    snapshot === null ||
    !isValidAuthPolicySnapshot(snapshot)

  if (policyUnavailable) {
    return {
      required: true,
      source: 'policy-failure',
      reason: 'policy_read_failed',
      policyDisabled: false,
      policyUnavailable: true,
    }
  }

  if (!snapshot.status) {
    return {
      required: true,
      source: 'client-policy',
      reason: 'policy_disabled',
      policyDisabled: true,
      policyUnavailable: false,
    }
  }

  const fieldRequired = snapshotObligationRequired(snapshot, clientType, occurrence)

  return {
    required: fieldRequired,
    source: 'client-policy',
    reason: 'allowed',
    policyDisabled: false,
    policyUnavailable: false,
  }
}

/**
 * CAP 前置能力事实：策略要求 CAP 但载体无 capSolver 时不可签发（由签发层拒绝 40122）。
 * 供 shared.service 的签发门与 provider 的等价门复用。
 */
export function resolveCapabilityObligation(
  clientType: IWalnutAdminClientType,
  requireCap: boolean,
): { satisfiable: boolean; carrierSupportsCap: boolean; required: boolean } {
  const supported = isWalnutAdminClientType(clientType) ? carrierSupportsCap(clientType) : false
  return {
    satisfiable: !(requireCap && !supported),
    carrierSupportsCap: supported,
    required: requireCap,
  }
}

/* ─────────────────────────── capabilities 视图 ─────────────────────────── */

export interface IWalnutAdminAuthCapabilitiesSettings {
  otp: {
    email: { enabled: boolean; sendEnabled: boolean; configured: boolean; newUserSignup: boolean }
    sms: { enabled: boolean; sendEnabled: boolean; configured: boolean; newUserSignup: boolean }
  }
  opaque: { enabled: boolean }
  qr: { enabled: boolean }
  oauth: { providers: IWalnutAdminAuthCapabilitiesOAuthProviders }
  wechat: { enabled: boolean }
}

function policyAllowsChannel(
  clientType: IWalnutAdminClientType,
  channel: IWalnutAdminLoginChannel,
  policy: IWalnutAdminAuthResolverPolicyInput | null | undefined,
): boolean {
  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return false
  }

  if (
    policy === undefined ||
    policy === null ||
    policy.readFailed === true ||
    policy.policy === null
  ) {
    return false
  }

  const snapshot = policy.policy
  if (!isValidAuthPolicySnapshot(snapshot) || !snapshot.status) return false

  return snapshotChannels(snapshot.allowedLoginChannels, clientType).includes(channel)
}

/**
 * 统一能力视图（纯函数）：载体能力 + 各通道公开可用性 + 注册策略摘要。
 * 可用性 = 载体能力（含静态通道 / 上限）× 全局设置 × clientType 端策略行；
 * 策略读取失败按不可用（fail-closed）。输出不含任何账号 / 密钥 / 模板 / 标识。
 */
export function resolveAuthCapabilities(input: {
  clientType: IWalnutAdminClientType
  settings: IWalnutAdminAuthCapabilitiesSettings
  policy: IWalnutAdminAuthResolverPolicyInput | null | undefined
}): IWalnutAdminAuthCapabilities {
  const clientType = isWalnutAdminClientType(input.clientType)
    ? input.clientType
    : ('admin-web' as IWalnutAdminClientType)
  const carrier: IWalnutAdminCarrierCapabilities = { ...getCarrierCapabilities(clientType) }
  const { settings, policy } = input

  const otpAvailable = policyAllowsChannel(clientType, 'otp', policy)
  const opaqueAvailable =
    carrierSupportsCapability(clientType, 'opaqueClient') &&
    policyAllowsChannel(clientType, 'opaque', policy)
  const qrAvailable =
    carrierSupportsCapability(clientType, 'qrConfirmUi') &&
    policyAllowsChannel(clientType, 'qr', policy)

  const oauthProviders: IWalnutAdminAuthCapabilitiesOAuthProviders = {
    google: settings.oauth.providers.google === true,
    github: settings.oauth.providers.github === true,
    gitee: settings.oauth.providers.gitee === true,
  }
  const oauthConfigured = oauthProviders.google || oauthProviders.github || oauthProviders.gitee
  const oauthAvailable = oauthConfigured && policyAllowsChannel(clientType, 'oauth', policy)

  const wechatAvailable =
    settings.wechat.enabled && policyAllowsChannel(clientType, 'wechat', policy)

  const registrationStatic = resolveChannelRegistration({
    channel: 'otp',
    clientType,
    newUserSignup: settings.otp.email.newUserSignup || settings.otp.sms.newUserSignup,
  })
  const registrationPolicyAllowed = policyAllowsChannel(clientType, 'otp', policy)
  const registrationAllowed = registrationStatic.allow && registrationPolicyAllowed

  return {
    carrier: {
      clientType: carrier.clientType,
      refreshToken: carrier.refreshToken,
      capSolver: carrier.capSolver,
      sign: carrier.sign,
      mfaFactorUi: carrier.mfaFactorUi,
      qrConfirmUi: carrier.qrConfirmUi,
      opaqueClient: carrier.opaqueClient,
    },
    channels: {
      otp: {
        email: {
          enabled: settings.otp.email.enabled && otpAvailable,
          sendEnabled: settings.otp.email.sendEnabled,
          configured: settings.otp.email.configured,
        },
        sms: {
          enabled: settings.otp.sms.enabled && otpAvailable,
          sendEnabled: settings.otp.sms.sendEnabled,
          configured: settings.otp.sms.configured,
        },
      },
      opaque: { enabled: settings.opaque.enabled && opaqueAvailable },
      qr: { enabled: settings.qr.enabled && qrAvailable },
      oauth: { enabled: oauthAvailable, providers: oauthProviders },
      wechat: { enabled: wechatAvailable, legacy: true },
    },
    registration: {
      allowed: registrationAllowed,
      defaultRoleKey: registrationAllowed ? registrationStatic.defaultRoleKey : null,
    },
  }
}

/** 供诊断 / 测试：某 clientType 默认允许通道（静态） */
export function staticAllowedLoginChannels(
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminLoginChannel[] {
  return getDefaultAllowedLoginChannels(clientType)
}
