import type {
  IWalnutAdminAuthCapabilities,
  IWalnutAdminAuthCapabilitiesOAuthProviders,
  IWalnutAdminCarrierCapabilities,
  IWalnutAdminClientPolicy,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminQrConfirmDecision,
  IWalnutAdminRealm,
  IWalnutAdminRealmPolicyFailureMode,
  IWalnutAdminRealmSecurityFloor,
} from '@walnut/contract'
import {
  CARRIER_REALM_CEILING,
  carrierSupportsCap,
  carrierSupportsCapability,
  CLIENT_CAPABILITIES,
  getCarrierCapabilities,
  getDefaultAllowedLoginChannels,
  isChannelAllowedForRealm,
  isChannelAllowedOnCarrier,
  isWalnutAdminClientType,
  isWalnutAdminLoginChannel,
  isWalnutAdminRealm,
  LOGIN_CHANNEL_POLICY,
  Realm,
  REALM_POLICY,
  REGISTRATION_POLICY,
  resolveAllowedLoginChannelsForClient,
  resolveChannelRegistration,
  resolveQrConfirmation,
} from '@walnut/contract'

/**
 * auth 策略纯函数解析层：零 Nest / DB / Redis 依赖，默认拒绝未知输入；策略行只能
 * 收窄静态上限，读失败语义由 REALM_POLICY.policyFailureMode 表达。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-realm-capability-unification-plan.md §2 / §3
 */

export type IWalnutAdminAuthResolverReason =
  | 'allowed'
  | 'invalid_input'
  | 'realm_not_allowed'
  | 'channel_not_allowed'
  | 'carrier_unsupported'
  | 'policy_disabled'
  | 'policy_read_failed'
  | 'signup_disabled'
  | 'channel_not_registrable'
  | 'target_not_allowed'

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
  /** 未装配 / 读取异常时传 null，由 failure mode 决定最严 / 下限 */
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

/** 单个布尔字段：缺失时按 realm floor / 载体能力保守回落（实际 service 恒给全量生效值） */
function snapshotBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** 策略生效通道：缺失 / 非法时回落到该 (realm, clientType) 的静态默认通道 */
function snapshotChannels(
  value: readonly IWalnutAdminLoginChannel[] | undefined,
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminLoginChannel[] {
  if (!Array.isArray(value)) return getDefaultAllowedLoginChannels(realm, clientType)
  return resolveAllowedLoginChannelsForClient(realm, clientType, value)
}

function snapshotMfaRequired(
  snapshot: IWalnutAdminAuthResolverPolicySnapshot,
  realm: IWalnutAdminRealm,
): boolean {
  const fallback = REALM_POLICY[realm]?.securityFloor.requireMfa ?? true
  return snapshotBoolean(snapshot.requireMfa, fallback)
}

function snapshotMfaSetupRequired(
  snapshot: IWalnutAdminAuthResolverPolicySnapshot,
  realm: IWalnutAdminRealm,
): boolean {
  const fallback = REALM_POLICY[realm]?.mfaSetupRequired ?? true
  return snapshotBoolean(snapshot.requireMfaSetup, fallback)
}

function snapshotObligationRequired(
  snapshot: IWalnutAdminAuthResolverPolicySnapshot,
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
  occurrence: IWalnutAdminAuthObligationKind,
): boolean {
  const floor = REALM_POLICY[realm]?.securityFloor
  if (occurrence === 'cap') {
    return snapshotBoolean(
      snapshot.requireCap,
      isWalnutAdminClientType(clientType) ? carrierSupportsCap(clientType) : true,
    )
  }
  if (occurrence === 'sign')
    return snapshotBoolean(snapshot.requireSign, floor?.requireSign ?? true)
  return snapshotBoolean(snapshot.requireDevice, floor?.requireDevice ?? true)
}

/* ─────────────────────────── 登录入口 ─────────────────────────── */

export interface IWalnutAdminAuthLoginEntryDecision {
  allow: boolean
  reason: IWalnutAdminAuthResolverReason
  /** 40137 / 40122 的归属：carrier / channel -> 40137；policy -> 40122 */
  code?: 40122 | 40137
  gate?: 'carrier' | 'channel' | 'policy'
}

/**
 * 登录入口决策：静态上限 / 通道能力放行后，再按策略行 status 与
 * allowed_login_channels 收窄；读取失败 fail-closed。
 */
export function resolveLoginEntry(input: {
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  channel: IWalnutAdminLoginChannel
  policy?: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthLoginEntryDecision {
  const { realm, clientType, channel, policy } = input

  if (!isWalnutAdminRealm(realm) || !isWalnutAdminClientType(clientType)) {
    return { allow: false, reason: 'invalid_input', code: 40137, gate: 'carrier' }
  }

  if (!isWalnutAdminLoginChannel(channel)) {
    return { allow: false, reason: 'channel_not_allowed', code: 40137, gate: 'channel' }
  }

  if (!CARRIER_REALM_CEILING[clientType].includes(realm)) {
    return { allow: false, reason: 'realm_not_allowed', code: 40137, gate: 'carrier' }
  }

  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return { allow: false, reason: 'carrier_unsupported', code: 40137, gate: 'channel' }
  }

  if (!isChannelAllowedForRealm(realm, channel)) {
    return { allow: false, reason: 'realm_not_allowed', code: 40137, gate: 'channel' }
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

    const effectiveChannels = snapshotChannels(snapshot.allowedLoginChannels, realm, clientType)

    if (!effectiveChannels.includes(channel)) {
      return { allow: false, reason: 'policy_disabled', code: 40122, gate: 'policy' }
    }
  }

  return { allow: true, reason: 'allowed' }
}

/** 端点入口单 realm 策略闸（原生 / 多 realm 共用；显式 policyStatus 覆盖只在单 realm 生效） */
export function resolveEntryRealmPolicyDecision(input: {
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  policyStatus?: boolean | null
  status?: boolean
  readFailed?: boolean
}): IWalnutAdminAuthLoginEntryDecision {
  const { realm, clientType, policyStatus } = input

  if (
    !isWalnutAdminRealm(realm) ||
    !isWalnutAdminClientType(clientType) ||
    !CARRIER_REALM_CEILING[clientType].includes(realm)
  ) {
    return { allow: false, reason: 'realm_not_allowed', code: 40122, gate: 'carrier' }
  }

  if (policyStatus === false) {
    return { allow: false, reason: 'policy_disabled', code: 40122, gate: 'policy' }
  }

  if (policyStatus === true || policyStatus === null) {
    return { allow: true, reason: 'allowed' }
  }

  if (input.readFailed === true) {
    return { allow: false, reason: 'policy_read_failed', code: 40122, gate: 'policy' }
  }

  if (input.status === false) {
    return { allow: false, reason: 'policy_disabled', code: 40122, gate: 'policy' }
  }

  return { allow: true, reason: 'allowed' }
}

/* ─────────────────────────── 注册 ─────────────────────────── */

export interface IWalnutAdminAuthRegistrationDecision {
  allow: boolean
  targetRealm: IWalnutAdminRealm | null
  reason: IWalnutAdminAuthResolverReason
  code?: 40108 | 40122
}

/**
 * 注册决策（纯函数）：自助注册目标域恒为 app；admin 不因 adminSignup 自动建号。
 * 策略读取失败返回 40122（policy_read_failed）；其余拒绝为 40108（signup banned）。
 * `adminSignup` 仅作为调用方事实传入但不参与「创建 admin」决策（语义降级为管理面专用）。
 */
export function resolveRegistration(input: {
  channel: IWalnutAdminLoginChannel
  clientType: IWalnutAdminClientType
  newUserSignup: boolean
  /** 保留事实字段，但本函数绝不据此创建 admin 账号 */
  adminSignup?: boolean
  policy?: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthRegistrationDecision {
  const { channel, clientType, newUserSignup, policy } = input

  if (!isWalnutAdminLoginChannel(channel) || !isWalnutAdminClientType(clientType)) {
    return { allow: false, targetRealm: null, reason: 'invalid_input', code: 40108 }
  }

  const staticDecision = resolveChannelRegistration({ channel, clientType, newUserSignup })

  if (!staticDecision.allow) {
    return {
      allow: false,
      targetRealm: staticDecision.targetRealm,
      reason: staticDecision.reason,
      code: 40108,
    }
  }

  const targetRealm = staticDecision.targetRealm

  if (targetRealm === null || targetRealm !== REGISTRATION_POLICY.defaultRealm) {
    return { allow: false, targetRealm, reason: 'target_not_allowed', code: 40108 }
  }

  if (!CARRIER_REALM_CEILING[clientType].includes(targetRealm)) {
    return { allow: false, targetRealm, reason: 'target_not_allowed', code: 40108 }
  }

  if (!isChannelAllowedOnCarrier(clientType, channel)) {
    return { allow: false, targetRealm, reason: 'carrier_unsupported', code: 40108 }
  }

  if (policy !== undefined && policy !== null) {
    if (policy.readFailed === true || policy.policy === null) {
      return { allow: false, targetRealm, reason: 'policy_read_failed', code: 40122 }
    }

    const snapshot = policy.policy

    if (!isValidAuthPolicySnapshot(snapshot)) {
      return { allow: false, targetRealm, reason: 'policy_read_failed', code: 40122 }
    }

    if (!snapshot.status) {
      return { allow: false, targetRealm, reason: 'policy_disabled', code: 40122 }
    }

    const effectiveChannels = snapshotChannels(
      snapshot.allowedLoginChannels,
      targetRealm,
      clientType,
    )

    if (!effectiveChannels.includes(channel)) {
      return { allow: false, targetRealm, reason: 'policy_disabled', code: 40122 }
    }
  }

  return { allow: true, targetRealm, reason: 'allowed' }
}

/* ─────────────────────────── QR 确认 ─────────────────────────── */

/** QR 确认矩阵解析（复用 contract 纯规则；保持 server 侧统一入口） */
export function resolveQrConfirmationDecision(input: {
  targetRealm: IWalnutAdminRealm | null
  allowedRealms: readonly IWalnutAdminRealm[]
  confirmerRealm: IWalnutAdminRealm
  confirmerClientType: IWalnutAdminClientType
}): IWalnutAdminQrConfirmDecision {
  return resolveQrConfirmation(input)
}

/* ─────────────────────────── MFA ─────────────────────────── */

function isVisitorOnlyRoleSet(roleNames: readonly string[] | null): boolean {
  if (roleNames === null || roleNames.length === 0) return false
  return roleNames.every((roleName) => roleName === 'visitor')
}

export interface IWalnutAdminAuthMfaResolverDecision {
  requireMfa: boolean
  requireMfaSetup: boolean
  visitorExempt: boolean
  failureMode: IWalnutAdminRealmPolicyFailureMode
  policyUnavailable: boolean
  policyDisabled: boolean
}

function failureModeOf(realm: IWalnutAdminRealm): IWalnutAdminRealmPolicyFailureMode {
  const mode = REALM_POLICY[realm]?.policyFailureMode
  // 未知值按 strict（默认拒绝）
  return mode === 'floor' ? 'floor' : 'strict'
}

function failureRequiresMfa(realm: IWalnutAdminRealm): boolean {
  const realmPolicy = REALM_POLICY[realm]
  if (realmPolicy === undefined) return true
  if (realmPolicy.policyFailureMode === 'strict') return true
  // AUTH-SEC-03：MFA 读失败一律 fail-closed。app realm 已具备 MFA 通道，
  // “app 无 MFA 通道 ⇒ 读失败回落 requireMfa=false”的旧前提已过时；floor
  // 只继续约束 Sign / Device 等非 MFA 义务的最低要求。
  return realm === Realm.APP || realmPolicy.securityFloor.requireMfa
}

/**
 * AT `mfaSetupRequired` UX 提示：策略字段 OR requireMfa，决定登录后是否先引导 MFA；
 * 仅提示、不是授权判据——真正拒绝由 `WalnutAdminGuardMFA` 按实时策略执行。
 */
export function resolveMfaSetupRequiredByPolicy(policy: {
  requireMfa: boolean
  requireMfaSetup: boolean
}): boolean {
  return policy.requireMfa === true || policy.requireMfaSetup === true
}

/**
 * MFA 义务：读失败时所有 realm（含 app）要求 MFA 且 requireMfaSetup=true
 * （否则 MfaGuard 会因未绑 MFA 且不要求 setup 而放行）；visitor 仅在
 * requireMfa=false 且 effective 恰为 visitor 时豁免；status=false 按 failure mode。
 */
export function resolveMfaDecision(input: {
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  effectiveRoleNames: readonly string[] | null
  policy: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthMfaResolverDecision {
  const { realm, effectiveRoleNames, policy } = input
  const validRealm = isWalnutAdminRealm(realm)
  const realmPolicy = validRealm ? REALM_POLICY[realm] : undefined
  const failureMode = validRealm ? failureModeOf(realm) : 'strict'
  const snapshot = policy?.policy ?? null
  const policyUnavailable =
    policy === null ||
    policy.readFailed === true ||
    snapshot === null ||
    !isValidAuthPolicySnapshot(snapshot)
  const policyDisabled = !policyUnavailable && snapshot !== null && !snapshot.status

  let requireMfa: boolean

  if (!validRealm) {
    requireMfa = true
  } else if (policyUnavailable) {
    requireMfa = failureRequiresMfa(realm)
  } else if (policyDisabled) {
    requireMfa = failureMode === 'strict'
  } else {
    requireMfa = snapshotMfaRequired(snapshot, realm)
  }

  const requireMfaSetup =
    policyUnavailable || policyDisabled
      ? // 读失败/停用回落时也必须把“要求 MFA”翻译成“未绑 MFA 即 40114”：
        // app realm 的 mfaSetupRequired 默认 false，不能让它抵消 requireMfa=true。
        requireMfa || (realmPolicy?.mfaSetupRequired ?? true)
      : snapshotMfaSetupRequired(snapshot, realm) || requireMfa

  const visitorExempt =
    (realmPolicy?.visitorMfaExempt ?? false) &&
    !requireMfa &&
    isVisitorOnlyRoleSet(effectiveRoleNames)

  return {
    requireMfa,
    requireMfaSetup,
    visitorExempt,
    failureMode,
    policyUnavailable,
    policyDisabled,
  }
}

/* ─────────────────────────── CAP / Sign / Device 义务 ─────────────────────────── */

export type IWalnutAdminAuthObligationKind = 'cap' | 'sign' | 'device'

export interface IWalnutAdminAuthObligationResolverResult {
  required: boolean
  source: 'client-policy' | 'policy-failure' | 'carrier-unsupported'
  reason: 'allowed' | 'policy_disabled' | 'policy_read_failed' | 'carrier_unsupported'
  policyDisabled: boolean
  policyUnavailable: boolean
}

function failureObligationRequired(
  realm: IWalnutAdminRealm,
  occurrence: IWalnutAdminAuthObligationKind,
): boolean {
  const realmPolicy = REALM_POLICY[realm]

  if (realmPolicy === undefined) return true

  // strict: 读失败按最严；floor: 按域安全下限（CAP 不在 floor，保持 fail-closed 以兼容既有行为）。
  if (realmPolicy.policyFailureMode === 'strict') return true
  if (occurrence === 'cap') return true
  if (occurrence === 'sign') return realmPolicy.securityFloor.requireSign
  return realmPolicy.securityFloor.requireDevice
}

/**
 * 通用义务解析（Sign / Device / CAP 的 client-policy 段）：
 * - 策略不可用 / readFailed → 按 failure mode（strict 最严；floor 按域 floor；CAP 恒 fail-closed）；
 * - status=false → 仍要求（与既有 CAP/Device/Sign 口径一致）；
 * - status=true → 读字段 requireSign / requireDevice / requireCap。
 */
export function resolveObligationDecision(input: {
  realm: IWalnutAdminRealm
  clientType: IWalnutAdminClientType
  occurrence: IWalnutAdminAuthObligationKind
  policy: IWalnutAdminAuthResolverPolicyInput | null
}): IWalnutAdminAuthObligationResolverResult {
  const { realm, clientType, occurrence, policy } = input

  if (!isWalnutAdminRealm(realm) || !isWalnutAdminClientType(clientType)) {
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
      required: failureObligationRequired(realm, occurrence),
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

  const fieldRequired = snapshotObligationRequired(snapshot, realm, clientType, occurrence)

  return {
    required: fieldRequired,
    source: 'client-policy',
    reason: 'allowed',
    policyDisabled: false,
    policyUnavailable: false,
  }
}

/** Sign 通道模式：由载体能力声明决定（browser / session），默认拒绝未知端为 browser? */
export function resolveSignChannelMode(
  clientType: IWalnutAdminClientType,
): 'anonymous' | 'session' {
  if (!isWalnutAdminClientType(clientType)) return 'anonymous'
  return CLIENT_CAPABILITIES[clientType].sign === 'session' ? 'session' : 'anonymous'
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

export function realmSecurityFloorOf(realm: IWalnutAdminRealm): IWalnutAdminRealmSecurityFloor {
  return REALM_POLICY[realm]?.securityFloor ?? REALM_POLICY.admin.securityFloor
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

export interface IWalnutAdminAuthCapabilitiesPolicyMap {
  admin?: IWalnutAdminAuthResolverPolicyInput | null
  app?: IWalnutAdminAuthResolverPolicyInput | null
}

function policyAllowsChannel(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
  channel: IWalnutAdminLoginChannel,
  policies: IWalnutAdminAuthCapabilitiesPolicyMap,
): boolean {
  if (
    !isChannelAllowedForRealm(realm, channel) ||
    !isChannelAllowedOnCarrier(clientType, channel)
  ) {
    return false
  }
  if (!CARRIER_REALM_CEILING[clientType].includes(realm)) return false

  const input = policies[realm]

  if (input === undefined || input === null || input.readFailed === true || input.policy === null) {
    return false
  }

  const snapshot = input.policy
  if (!isValidAuthPolicySnapshot(snapshot) || !snapshot.status) return false

  return snapshotChannels(snapshot.allowedLoginChannels, realm, clientType).includes(channel)
}

function channelAllowedOnAnyRealm(
  clientType: IWalnutAdminClientType,
  channel: IWalnutAdminLoginChannel,
  policies: IWalnutAdminAuthCapabilitiesPolicyMap,
): boolean {
  if (!isWalnutAdminClientType(clientType) || !isWalnutAdminLoginChannel(channel)) return false
  if (!isChannelAllowedOnCarrier(clientType, channel)) return false

  return LOGIN_CHANNEL_POLICY[channel].allowedRealms.some((realm) =>
    policyAllowsChannel(realm, clientType, channel, policies),
  )
}

/**
 * 统一能力视图（纯函数）：载体能力 + 各通道公开可用性 + 注册策略摘要。
 * 可用性 = 载体能力（含静态通道 / 上限）× 全局 app 设置 × (realm, clientType) 策略行；
 * 策略读取失败按不可用（fail-closed）。输出不含任何账号 / 密钥 / 模板 / 标识。
 */
export function resolveAuthCapabilities(input: {
  clientType: IWalnutAdminClientType
  settings: IWalnutAdminAuthCapabilitiesSettings
  policies: IWalnutAdminAuthCapabilitiesPolicyMap
}): IWalnutAdminAuthCapabilities {
  const clientType = isWalnutAdminClientType(input.clientType)
    ? input.clientType
    : ('admin-web' as IWalnutAdminClientType)
  const carrier: IWalnutAdminCarrierCapabilities = { ...getCarrierCapabilities(clientType) }
  const { settings, policies } = input

  const otpAvailable = channelAllowedOnAnyRealm(clientType, 'otp', policies)
  const opaqueAvailable =
    carrierSupportsCapability(clientType, 'opaqueClient') &&
    channelAllowedOnAnyRealm(clientType, 'opaque', policies)
  const qrAvailable =
    carrierSupportsCapability(clientType, 'qrConfirmUi') &&
    channelAllowedOnAnyRealm(clientType, 'qr', policies)

  const oauthProviders: IWalnutAdminAuthCapabilitiesOAuthProviders = {
    google: settings.oauth.providers.google === true,
    github: settings.oauth.providers.github === true,
    gitee: settings.oauth.providers.gitee === true,
  }
  const oauthConfigured = oauthProviders.google || oauthProviders.github || oauthProviders.gitee
  const oauthAvailable =
    oauthConfigured && policyAllowsChannel('admin', clientType, 'oauth', policies)

  const wechatAvailable =
    settings.wechat.enabled && policyAllowsChannel('app', clientType, 'wechat', policies)

  const registrationStatic = resolveChannelRegistration({
    channel: 'otp',
    clientType,
    newUserSignup: settings.otp.email.newUserSignup || settings.otp.sms.newUserSignup,
  })
  const registrationPolicyAllowed = policyAllowsChannel('app', clientType, 'otp', policies)
  const registrationAllowed =
    registrationStatic.allow && registrationStatic.targetRealm !== null && registrationPolicyAllowed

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
      targetRealm: REGISTRATION_POLICY.defaultRealm,
      allowedRealms: REGISTRATION_POLICY.allowedRealms,
    },
  }
}

/** 供诊断 / 测试：某 (realm, clientType) 默认允许通道（静态） */
export function staticAllowedLoginChannels(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminLoginChannel[] {
  return getDefaultAllowedLoginChannels(realm, clientType)
}
