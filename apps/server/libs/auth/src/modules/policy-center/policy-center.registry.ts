import type {
  IWalnutAdminPolicyCenterBoundaryClass,
  IWalnutAdminPolicyCenterDescriptor,
  IWalnutAdminPolicyCenterObserveStrategy,
  IWalnutAdminPolicyCenterScope,
  IWalnutAdminPolicyCenterValueSource,
} from '@walnut/contract'
import { createHash } from 'node:crypto'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS } from '@walnut-server/const/app/cleanup'
import {
  WalnutAdminConstInvariantSettingKeys,
  WalnutAdminConstMigratedAppSettingKeys,
} from '@walnut-server/const/app/policy-setting'
import { WalnutAdminConstCryptoHKDFInfo } from '@walnut-server/const/app/setting'
import { WalnutAdminConstRoleMode, WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import {
  CARRIER_REALM_CEILING,
  CLIENT_CAPABILITIES,
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientType,
  ClientTypeList,
  LOGIN_CHANNEL_POLICY,
  LoginChannel,
  PolicyCenterBoundaryClass,
  PolicyCenterObserveStrategy,
  QR_CONFIRM_MATRIX,
  REALM_POLICY,
  REALM_SECURITY_FLOOR,
  RealmList,
  REGISTRATION_POLICY,
  WalnutAdminConstAppSettingForceQuitStrategy,
  WalnutAdminConstAppSettingScopeType,
} from '@walnut/contract'

/**
 * 目录版本（描述符结构与元数据的版本；变更描述符必须 bump）。
 * 1.3.0：F-06 whitelist `minItems` 1 → 0（空数组 = 全部拒绝，与 failClosedValue 自洽）。
 * 1.4.0：新增 `auth.response-sign.runtime`（响应签 v3 协商 / 错误壳 / 匿名 / sign-free / extraPaths）
 *        与数组字段 `itemPattern`（extraPaths 受控路径校验）。
 */
export const POLICY_CENTER_CATALOG_VERSION = '1.4.0'

export interface IPolicyFieldSpec {
  type: 'boolean' | 'number' | 'string' | 'enum' | 'array'
  integer?: boolean
  min?: number
  max?: number
  enumValues?: readonly string[]
  items?: 'string'
  minItems?: number
  maxItems?: number
  /** array 字段每个元素的额外正则（如 extraPaths 受控路径）；元素须为 string。 */
  itemPattern?: RegExp
  pattern?: RegExp
  nullable?: boolean
}

export type IPolicyValueSchema =
  | { kind: 'object'; fields: Record<string, IPolicyFieldSpec>; required?: readonly string[] }
  | { kind: 'number'; integer?: boolean; min?: number; max?: number }
  | { kind: 'boolean' }
  | {
      kind: 'array'
      items: 'string'
      minItems?: number
      maxItems?: number
      itemPattern?: RegExp
    }
  | { kind: 'string'; pattern?: RegExp }
  | { kind: 'matrix'; dimensions: readonly string[] }
  | { kind: 'client-policy'; fields?: readonly string[] }

export interface IPolicyFamilyDefinition {
  descriptor: IWalnutAdminPolicyCenterDescriptor
  valueSchema: IPolicyValueSchema
  /** 读取失败/非法值时的失败关闭回落值（不得比安全方向更宽松） */
  failClosedValue: unknown
  /** 允许通过策略中心更新值的族（false = 只读投影 / 由既有专用 API 写） */
  valueEditable: boolean
  /**
   * 显式 observe 语义（descriptor.observeStrategy 的本地镜像）：
   * - preview：仅非安全运行期调参，observe 只观测不生效；
   * - enforce-only：安全拒绝路径 / 不变量 / 应急开关，恒 enforce。
   */
  observeStrategy: IWalnutAdminPolicyCenterObserveStrategy
}

const NUMBER_01: IPolicyFieldSpec = { type: 'number', integer: true, min: 0, max: 1 }

const FORCE_QUIT_STRATEGIES = Object.values(
  WalnutAdminConstAppSettingForceQuitStrategy,
) as readonly string[]

function defaultForceQuitConfig(): Record<string, string> {
  const S = WalnutAdminConstAppSettingForceQuitStrategy
  return {
    updatePass: S.FORCE_IMMEDIATE_SIGNOUT,
    resetPass: S.FORCE_COUNTDOWN_MODAL,
    updateEmail: S.FORCE_COUNTDOWN_MODAL,
    updatePhoneNumber: S.FORCE_COUNTDOWN_MODAL,
    forceQuitOnline: S.FORCE_IMMEDIATE_SIGNOUT,
    forceQuitOffline: S.FORCE_COUNTDOWN_MODAL,
    currentRoleBanned: S.FORCE_IMMEDIATE_SIGNOUT,
    currentUserBanned: S.FORCE_IMMEDIATE_SIGNOUT,
    deviceBanned: S.FORCE_IMMEDIATE_SIGNOUT,
    deviceHighRisk: S.FORCE_COUNTDOWN_MODAL,
    versionUpgrade: S.MANUAL_COUNTDOWN_MODAL,
    userKickOther: S.MANUAL_COUNTDOWN_MODAL,
  }
}

const FORCE_QUIT_FIELDS: Record<string, IPolicyFieldSpec> = Object.fromEntries(
  Object.keys(defaultForceQuitConfig()).map((key) => [
    key,
    { type: 'enum' as const, enumValues: FORCE_QUIT_STRATEGIES },
  ]),
)

const OTP_FIELDS: Record<string, IPolicyFieldSpec> = {
  authEnable: NUMBER_01,
  sendEnable: NUMBER_01,
  verifyFigure: { type: 'number', integer: true, min: 4, max: 8 },
  verifyTtl: { type: 'number', integer: true, min: 30, max: 3600 },
  sendLimit: { type: 'number', integer: true, min: 1, max: 1000 },
  sendTtl: { type: 'number', integer: true, min: 10, max: 86400 },
  newUserSignup: NUMBER_01,
  dailyLimit: { type: 'number', integer: true, min: 0, max: 1000000 },
}

function defineFamily(input: {
  key: string
  group: string
  boundaryClass: IWalnutAdminPolicyCenterBoundaryClass
  scopeDimensions: readonly string[]
  valueType: string
  schema: IPolicyValueSchema
  publicSchema?: Record<string, unknown>
  constraints?: Record<string, unknown>
  defaultValue: unknown
  failClosedValue?: unknown
  priority: readonly string[]
  owner: string
  consumers: readonly string[]
  editable: boolean
  valueEditable?: boolean
  source: string
  observeAllowed?: boolean
  observeStrategy?: IWalnutAdminPolicyCenterObserveStrategy
  description: string
}): IPolicyFamilyDefinition {
  // 显式语义优先；兼容旧调用点的 observeAllowed=false 映射为 enforce-only。
  const observeStrategy: IWalnutAdminPolicyCenterObserveStrategy =
    input.observeStrategy ??
    (input.observeAllowed === true
      ? PolicyCenterObserveStrategy.PREVIEW
      : PolicyCenterObserveStrategy.ENFORCE_ONLY)
  const observeAllowed = observeStrategy === PolicyCenterObserveStrategy.PREVIEW
  const descriptor: IWalnutAdminPolicyCenterDescriptor = {
    key: input.key,
    group: input.group,
    boundaryClass: input.boundaryClass,
    scopeDimensions: input.scopeDimensions,
    valueType: input.valueType,
    schema: input.publicSchema ?? input.schema,
    constraints: input.constraints ?? {},
    defaultValue: input.defaultValue,
    priority: input.priority,
    owner: input.owner,
    consumers: input.consumers,
    editable: input.editable,
    source: input.source,
    observeAllowed,
    observeStrategy,
    description: input.description,
  }

  return {
    descriptor,
    valueSchema: input.schema,
    failClosedValue: input.failClosedValue ?? input.defaultValue,
    valueEditable: input.valueEditable ?? input.editable,
    observeStrategy,
  }
}

/** 静态不变量/下限投影（只读，来源 contract；DB/env 不得放宽） */
export const STATIC_INVARIANT_VALUES: Readonly<Record<string, unknown>> = Object.freeze({
  'auth.realm-policy': REALM_POLICY,
  'auth.realm-security-floor': REALM_SECURITY_FLOOR,
  'auth.client-capabilities': CLIENT_CAPABILITIES,
  'auth.carrier-realm-ceiling': CARRIER_REALM_CEILING,
  'auth.login-channel-policy': LOGIN_CHANNEL_POLICY,
  'auth.registration-policy': REGISTRATION_POLICY,
  'auth.qr-confirm-matrix': QR_CONFIRM_MATRIX,
  'auth.kernel-error-ownership': {
    '40122': 'RealmGuard / AuthPolicyService (policy / realm entry)',
    '40137': 'AuthPolicyService / login entry static matrix (channel / carrier)',
    '40105': 'AuthorizationGuard (permission / visitor-deny)',
    '40106': 'AuthorizationGuard (role)',
    '40121': 'JwtAccessGuard / AuthPolicyService (identity consistency)',
    '40099': 'ValidationPipe / entry declaration validation',
    '40003': 'optimistic lock conflict (auth_client_policy / policy center)',
  },
  'auth.guard-order': [
    'IP',
    'Security',
    'Device',
    'Risk(pre-auth)',
    'CAP(pre-auth)',
    'JWT',
    'Realm',
    'Risk(post-auth)',
    'CAP(post-auth)',
    'MFA',
    'Sign',
    'Lock',
    'Throttler',
    'Authorization',
  ],
  [WalnutAdminConstInvariantSettingKeys.APP_CRYPTO_HKDF_INFO]: WalnutAdminConstCryptoHKDFInfo,
})

/** 迁移自 app_setting 的有界策略族（权威值由 Policy Center 存储，兼容回读旧 app_setting 缓存） */
export const MIGRATED_APP_SETTING_POLICY_KEYS = WalnutAdminConstMigratedAppSettingKeys

export const MIGRATED_APP_SETTING_POLICY_KEY_SET: ReadonlySet<string> = new Set<string>(
  MIGRATED_APP_SETTING_POLICY_KEYS,
)

const CLIENT_POLICY_FIELDS = [
  'allowConcurrent',
  'shareToken',
  'maxSessions',
  'onNewLogin',
  'replaceScope',
  'absoluteTtlSeconds',
  'allowedLoginChannels',
  'requireDevice',
  'requireSign',
  'requireCap',
  'requireMfa',
  'requireMfaSetup',
  'status',
] as const

export const POLICY_FAMILIES: readonly IPolicyFamilyDefinition[] = Object.freeze([
  // ── 安全不变量 / 下限（只读）───────────────────────────────────────────────
  defineFamily({
    key: 'auth.realm-policy',
    group: 'admission',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['realm'],
    valueType: 'matrix',
    schema: { kind: 'matrix', dimensions: ['realm'] },
    defaultValue: REALM_POLICY,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['AuthPolicyService', 'RealmGuard', 'AuthClientPolicyService'],
    editable: false,
    source: 'contract:auth-policy.REALM_POLICY',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '账号域静态下限 / 默认（安全 floor、失败语义、默认 TTL）；DB / env 不可放宽',
  }),
  defineFamily({
    key: 'auth.realm-security-floor',
    group: 'admission',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['realm'],
    valueType: 'matrix',
    schema: { kind: 'matrix', dimensions: ['realm'] },
    defaultValue: REALM_SECURITY_FLOOR,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['AuthClientPolicyService', 'AuthPolicyService'],
    editable: false,
    source: 'contract:client.REALM_SECURITY_FLOOR',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '各 realm 的 requireDevice/requireSign/requireMfa 安全下限（只读投影）',
  }),
  defineFamily({
    key: 'auth.client-capabilities',
    group: 'carrier',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['clientType'],
    valueType: 'matrix',
    schema: { kind: 'matrix', dimensions: ['clientType'] },
    defaultValue: CLIENT_CAPABILITIES,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['AuthPolicyService', 'resolveAuthCapabilities', 'AppAuthCapabilitiesService'],
    editable: false,
    source: 'contract:auth-policy.CLIENT_CAPABILITIES',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '四端载体能力声明（RT 通道 / CAP / sign / MFA UI / QR UI / OPAQUE 客户端）',
  }),
  defineFamily({
    key: 'auth.carrier-realm-ceiling',
    group: 'carrier',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['clientType'],
    valueType: 'matrix',
    schema: { kind: 'matrix', dimensions: ['clientType', 'realm'] },
    defaultValue: CARRIER_REALM_CEILING,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['AuthPolicyService', 'RealmGuard', 'resolveLoginEntry'],
    editable: false,
    source: 'contract:auth-policy.CARRIER_REALM_CEILING',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '载体允许承载的账号域静态上限（策略行只能收窄）',
  }),
  defineFamily({
    key: 'auth.login-channel-policy',
    group: 'channel',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['channel'],
    valueType: 'matrix',
    schema: { kind: 'matrix', dimensions: ['channel'] },
    defaultValue: LOGIN_CHANNEL_POLICY,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['resolveLoginEntry', 'resolveChannelRegistration', 'resolveAuthCapabilities'],
    editable: false,
    source: 'contract:auth-policy.LOGIN_CHANNEL_POLICY',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '登录通道静态矩阵（允许域 / 载体 / 能力 / 注册目标）',
  }),
  defineFamily({
    key: 'auth.registration-policy',
    group: 'channel',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: { kind: 'object', fields: {} },
    defaultValue: REGISTRATION_POLICY,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['resolveRegistration', 'resolveAuthCapabilities', 'AuthPolicyService'],
    editable: false,
    source: 'contract:auth-policy.REGISTRATION_POLICY',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '公共自助注册只落 app 域；admin 不因共享登录自动建号',
  }),
  defineFamily({
    key: 'auth.qr-confirm-matrix',
    group: 'channel',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['targetRealm', 'confirmerRealm'],
    valueType: 'matrix',
    schema: { kind: 'matrix', dimensions: ['targetRealm', 'confirmerRealm'] },
    defaultValue: QR_CONFIRM_MATRIX,
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['resolveQrConfirmationDecision', 'QrService'],
    editable: false,
    source: 'contract:auth-policy.QR_CONFIRM_MATRIX',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'QR 确认矩阵（目标域 × 确认端账号域严格同域 / neutral 票）',
  }),
  defineFamily({
    key: 'auth.kernel-error-ownership',
    group: 'admission',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['errorCode'],
    valueType: 'object',
    schema: { kind: 'object', fields: {} },
    defaultValue: STATIC_INVARIANT_VALUES['auth.kernel-error-ownership'],
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['RealmGuard', 'AuthorizationGuard', 'JwtAccessGuard'],
    editable: false,
    source: 'server:auth-policy-invariants',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '错误码 owner 汇总（只读，不随策略配置变化）',
  }),
  defineFamily({
    key: 'auth.guard-order',
    group: 'admission',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['global'],
    valueType: 'array',
    schema: { kind: 'array', items: 'string', minItems: 1 },
    defaultValue: STATIC_INVARIANT_VALUES['auth.guard-order'],
    priority: ['contract'],
    owner: 'auth-backend-owner',
    consumers: ['AppModule', 'guard-order.drift.spec'],
    editable: false,
    source: 'server:APP_GUARD order',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '全局 guard 执行顺序（14 条；只读投影，改动必须同步 guard-order drift spec）',
  }),
  defineFamily({
    key: WalnutAdminConstInvariantSettingKeys.APP_CRYPTO_HKDF_INFO,
    group: 'crypto',
    boundaryClass: PolicyCenterBoundaryClass.INVARIANT,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: { API_SIGN: { type: 'string', pattern: /\S/ } },
      required: ['API_SIGN'],
    },
    defaultValue: WalnutAdminConstCryptoHKDFInfo,
    priority: ['contract'],
    owner: 'security-owner',
    consumers: [
      'WalnutAdminConstCryptoHKDFInfo',
      'SecuritySignService',
      'AuthSessionService.deriveApiSignKey',
    ],
    editable: false,
    source: 'contract:HKDF invariant',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'HKDF info 参数属于签名 / 加密不变量，只读展示，不可由 DB/env 修改',
  }),

  // ── 有界可调：端级策略行（既有专用管理 API 写入）────────────────────────────
  defineFamily({
    key: 'auth.client-policy',
    group: 'admission',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['realm', 'clientType'],
    valueType: 'object',
    schema: {
      kind: 'client-policy',
      fields: [...CLIENT_POLICY_FIELDS],
    },
    publicSchema: {
      fields: [...CLIENT_POLICY_FIELDS],
      editablePipeline: '/system/auth/policy (AuthClientPolicyAdminService)',
      ranges: {
        maxSessions: [CLIENT_POLICY_MAX_SESSIONS_MIN, CLIENT_POLICY_MAX_SESSIONS_MAX],
        absoluteTtlSeconds: [
          CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
          CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
        ],
        onNewLogin: Object.values(ClientPolicyOnNewLogin),
        replaceScope: Object.values(ClientPolicyReplaceScope),
      },
    },
    constraints: {
      realms: RealmList,
      clientTypes: ClientTypeList,
      floor: 'REALM_SECURITY_FLOOR > client-policy row > env > default',
      selfLock: 'cannot disable current request endpoint / last admin-realm endpoint',
    },
    defaultValue: null,
    failClosedValue: { status: false },
    priority: ['realm-floor', 'row', 'env', 'default', 'contract-capability'],
    owner: 'auth-backend-owner',
    consumers: [
      'AuthClientPolicyService',
      'AuthPolicyService',
      'RealmGuard',
      'SignGuard',
      'CapGuard',
      'MfaGuard',
      'DeviceGuard',
    ],
    editable: true,
    valueEditable: false,
    source: 'auth_client_policy',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description:
      '按 (realm, clientType) 的登录 / 会话 / 义务策略行；写路径走既有管理面并经策略中心记录 revision',
  }),

  // ── 有界可调：从 app_setting 迁出的安全 / 通道 / 角色策略族 ───────────────────
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        authEnable: NUMBER_01,
        register: NUMBER_01,
        forget: NUMBER_01,
        change: NUMBER_01,
      },
    },
    // 与旧 app_setting seed 语义对齐（迁移前默认 OPAQUE 登录/注册/忘记/改密全开）；
    // 读失败/非法值仍落 failClosedValue（全关），保持 fail-closed。
    defaultValue: { authEnable: 1, register: 1, forget: 1, change: 1 },
    failClosedValue: { authEnable: 0, register: 0, forget: 0, change: 0 },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'AppTechCacheAppSettingsService.getAuthOpaqueConfig',
      'Opaque login/register/forget',
    ],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'OPAQUE 口令认证通道开关（登录 / 注册 / 忘记 / 改密）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: { kind: 'object', fields: OTP_FIELDS },
    // 与旧 app_setting seed 语义对齐（迁移前默认认证/发送开启、匿名注册关闭）；
    // 读失败/非法值仍落 failClosedValue（authEnable/sendEnable=0），保持 fail-closed。
    defaultValue: {
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    },
    failClosedValue: {
      authEnable: 0,
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'OtpSettingService',
      'AppAuthCapabilitiesService',
      'AppSettingService.getAuthSettings',
    ],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '邮箱 OTP 通道开关 / 验证码长度与 TTL / 发送限流 / 注册开关（adminSignup 已废弃）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: { kind: 'object', fields: OTP_FIELDS },
    // 与旧 app_setting seed 语义对齐（迁移前默认认证/发送开启、匿名注册关闭）；
    // 读失败/非法值仍落 failClosedValue（authEnable/sendEnable=0），保持 fail-closed。
    defaultValue: {
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    },
    failClosedValue: {
      authEnable: 0,
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'OtpSettingService',
      'AppAuthCapabilitiesService',
      'AppSettingService.getAuthSettings',
    ],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '短信 OTP 通道开关 / 验证码长度与 TTL / 发送限流 / 注册开关（adminSignup 已废弃）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        authEnable: NUMBER_01,
        newUserSignup: NUMBER_01,
        loginLimit: { type: 'number', integer: true, min: 1, max: 100000 },
        loginTtl: { type: 'number', integer: true, min: 1, max: 3600 },
      },
    },
    defaultValue: { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 },
    failClosedValue: { authEnable: 0, newUserSignup: 0, loginLimit: 20, loginTtl: 60 },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: ['WechatSettingService', 'AppAuthCapabilitiesService'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '小程序微信登录开关 / 建号开关 / 登录限流',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_QR,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'number',
    schema: { kind: 'number', integer: true, min: 0, max: 1 },
    defaultValue: 0,
    failClosedValue: 0,
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: ['LoginIntentSettingService.isQrEnabled', 'AppSettingService.getAuthSettings'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '扫码登录入口开关（0 关闭 / 1 开启；未配置 = 关闭 fail-closed）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'number',
    schema: { kind: 'number', integer: true, min: 0, max: 1 },
    defaultValue: 0,
    failClosedValue: 0,
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'LoginIntentSettingService.isDeviceLoginEnabled',
      'AppSettingService.getAuthSettings',
    ],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '本机桌面端一键登录入口开关（0 关闭 / 1 开启；未配置 = 关闭 fail-closed）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_AUTH_MFA,
    group: 'auth-channel',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: { methodsRequiredCount: { type: 'number', integer: true, min: 1, max: 3 } },
    },
    defaultValue: { methodsRequiredCount: 1 },
    failClosedValue: { methodsRequiredCount: 1 },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: ['UserMfaSharedService'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'MFA 必需因子数量（1..3）',
  }),
  ...(
    [
      [WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB, 'GitHub'],
      [WalnutAdminConstAppSettingKeys.APP_AUTH_GITEE, 'Gitee'],
      [WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE, 'Google'],
    ] as const
  ).map(([key, label]) =>
    defineFamily({
      key,
      group: 'auth-channel',
      boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
      scopeDimensions: ['global'],
      valueType: 'object',
      schema: { kind: 'object', fields: { authEnable: NUMBER_01, newUserSignup: NUMBER_01 } },
      // 与旧 app_setting seed 语义对齐（迁移前默认 OAuth 通道开启、新用户注册关闭）；
      // 读失败/非法值仍落 failClosedValue（全关），保持 fail-closed。
      defaultValue: { authEnable: 1, newUserSignup: 0 },
      failClosedValue: { authEnable: 0, newUserSignup: 0 },
      priority: ['policy-center', 'default'],
      owner: 'auth-backend-owner',
      consumers: ['OAuth service/capabilities', 'AppSettingService.getAuthSettings'],
      editable: true,
      source: 'sys_policy_value (Policy Center sole authority)',
      observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
      description: `${label} OAuth 通道开关 / 新用户注册开关`,
    }),
  ),

  // ── 有界可调：CAP / 会话 / 请求安全 ────────────────────────────────────────
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_GLOBAL_CAPJS_CONFIG,
    group: 'security',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        count: { type: 'number', integer: true, min: 1, max: 1000 },
        size: { type: 'number', integer: true, min: 4, max: 128 },
        difficulty: { type: 'number', integer: true, min: 1, max: 10 },
        ttl: { type: 'number', integer: true, min: 1, max: 86400 },
        throttleLimit: { type: 'number', integer: true, min: 1, max: 10000 },
        throttleTtl: { type: 'number', integer: true, min: 1, max: 86400 },
      },
    },
    defaultValue: {
      count: 10,
      size: 16,
      difficulty: 4,
      ttl: 3600,
      throttleLimit: 4,
      throttleTtl: 60,
    },
    failClosedValue: {
      count: 10,
      size: 16,
      difficulty: 4,
      ttl: 3600,
      throttleLimit: 4,
      throttleTtl: 60,
    },
    constraints: { ttlUnit: 'seconds' },
    priority: ['policy-center', 'default'],
    owner: 'security-owner',
    consumers: ['AppTechCacheAppSettingsService.getCapJSConfig', 'CapService', 'CapCacheService'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'cap.js 挑战 / 限流配置（ttl 单位为秒，禁止毫秒混用）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_GLOBAL_FORCE_QUIT_CONFIG,
    group: 'security',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: { kind: 'object', fields: FORCE_QUIT_FIELDS },
    defaultValue: defaultForceQuitConfig(),
    failClosedValue: defaultForceQuitConfig(),
    priority: ['policy-center', 'default'],
    owner: 'security-owner',
    consumers: [
      'AppTechCacheAppSettingsService.getForceQuitConfig',
      'SocketGateway',
      'MonitorUserSharedService',
    ],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '会话强制退出交互策略映射（按 revokeReason）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST,
    group: 'security',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'array',
    schema: { kind: 'array', items: 'string', minItems: 0, maxItems: 10000 },
    defaultValue: [],
    // F-02：黑名单是 deny-list，`[]` 是最宽松值。读失败时投影 deny-all 哨兵 `'*'`，
    // SharedIpService.isIpBlacklisted 见 `'*'` 对所有 IP 返回 true（fail-closed）。
    failClosedValue: ['*'],
    priority: ['policy-center', 'default'],
    owner: 'security-owner',
    consumers: ['SharedIpService', 'SecurityGuard', 'IpGuard'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description:
      "永久 IP 黑名单（字符串数组；写路径经策略中心 / 既有 IP 服务；failClosedValue=['*'] 为 deny-all 哨兵）",
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_GLOBAL_OS_WHITELIST,
    group: 'security',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'array',
    // F-06：`[]` 是 failClosedValue（全部拒绝）且语义合法，schema 必须允许空数组
    // （SecurityGuard.isInWhiteList 对空名单恒 false → 全拒绝），不能 minItems:1 自相矛盾。
    schema: { kind: 'array', items: 'string', minItems: 0, maxItems: 200 },
    defaultValue: ['Mobile', 'Mac OS', 'Windows', 'UNIX', 'Linux', 'iOS', 'Android', 'Ubuntu'],
    failClosedValue: [],
    priority: ['policy-center', 'default'],
    owner: 'security-owner',
    consumers: ['WalnutAdminGuardSecurity'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'User-Agent OS 白名单（空数组 = 全拒绝 fail-closed）',
  }),
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_GLOBAL_BROWSER_WHITELIST,
    group: 'security',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'array',
    // F-06：同 OS 白名单，空数组 = 全部拒绝，是合法的 failClosedValue。
    schema: { kind: 'array', items: 'string', minItems: 0, maxItems: 200 },
    defaultValue: [
      'IE',
      'Safari',
      'Mobile Safari',
      'Edge',
      'Opera',
      'Chrome',
      'Mobile Chrome',
      'Firefox',
      'Samsung Browser',
      'UCBrowser',
      'WeChat',
    ],
    failClosedValue: [],
    priority: ['policy-center', 'default'],
    owner: 'security-owner',
    consumers: ['WalnutAdminGuardSecurity'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: 'User-Agent 浏览器白名单（空数组 = 全拒绝 fail-closed）',
  }),

  // ── 有界可调：角色 / 授权行为（admin.default.role 并入 defaultRole）────────────
  defineFamily({
    key: WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE,
    group: 'role',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        scope: {
          type: 'enum',
          enumValues: [
            WalnutAdminConstAppSettingScopeType.GLOBAL,
            WalnutAdminConstAppSettingScopeType.LOCAL,
          ],
        },
        globalValue: {
          type: 'enum',
          enumValues: [WalnutAdminConstRoleMode.COMBINE, WalnutAdminConstRoleMode.SWITCH],
        },
        localKey: { type: 'string', pattern: /\S/ },
        defaultRole: { type: 'string', pattern: /^[0-9a-f-]{36}$/i },
      },
      required: ['scope', 'globalValue', 'defaultRole'],
    },
    defaultValue: {
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: WalnutAdminConstRoleMode.COMBINE,
      localKey: 'roleMode',
      defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
    },
    failClosedValue: {
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: WalnutAdminConstRoleMode.SWITCH,
      localKey: 'roleMode',
      defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
    },
    constraints: {
      defaultRole: 'must be an assignable non-safe role uuid (existing setting validator)',
      dedupedLegacyKey: 'app.default.role',
    },
    priority: ['policy-center', 'default'],
    owner: 'system-owner',
    consumers: [
      'DataScopeService',
      'RbacAuthorizationProvider',
      'SysRoleSharedService',
      'SysUserCrudService',
    ],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority; app.default.role deduped)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description:
      '有效角色模式（GLOBAL/SWITCH 或 LOCAL 按用户行）/ 默认角色（并入 app.default.role）',
  }),

  // ── 有界可调：运行期调参（preview observe 仅观测；不改变任何安全判定）───────
  defineFamily({
    key: 'auth.cleanup.retention',
    group: 'thresholds',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        rtRetentionDays: { type: 'number', integer: true, min: 1, max: 3650 },
        logRetentionDays: { type: 'number', integer: true, min: 30, max: 3650 },
        orphanMinAgeMs: { type: 'number', integer: true, min: 60000, max: 604800000 },
        dryRun: { type: 'boolean' },
      },
    },
    defaultValue: {
      rtRetentionDays: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.rtRetentionDays,
      logRetentionDays: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.logRetentionDays,
      orphanMinAgeMs: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.orphanMinAgeMs,
      dryRun: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.dryRun,
    },
    failClosedValue: {
      rtRetentionDays: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.rtRetentionDays,
      logRetentionDays: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.logRetentionDays,
      orphanMinAgeMs: WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS.orphanMinAgeMs,
      dryRun: false,
    },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'AuthRefreshTokenPgPurgeService',
      'AuthRefreshLegacyReportService',
      'AuthOrphanSessionPurgeService',
      'AuthClientPolicyAuditService',
      'SysLogAuthPurgeService',
    ],
    editable: true,
    source: 'sys_policy_value',
    observeStrategy: PolicyCenterObserveStrategy.PREVIEW,
    description:
      '清理保留期 / dry-run（RT 7d、sys_log_auth 180d 默认；observe 仅观测候选值不生效）',
  }),
  defineFamily({
    key: 'auth.observation.thresholds',
    group: 'thresholds',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        windowDays: { type: 'number', integer: true, min: 1, max: 365 },
        expiryWarningDays: { type: 'number', integer: true, min: 1, max: 90 },
        minSamples: { type: 'number', integer: true, min: 0, max: 1000000 },
        allowDenyRate: { type: 'number', min: 0, max: 1 },
      },
    },
    defaultValue: { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
    failClosedValue: { windowDays: 30, expiryWarningDays: 7, minSamples: 0, allowDenyRate: 0 },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'PolicyCenterObservationService',
      'PolicyCenterRuntimeService',
      'policy center expiry warnings / runbook',
    ],
    editable: true,
    source: 'sys_policy_value',
    observeStrategy: PolicyCenterObserveStrategy.PREVIEW,
    description: '30 天观察窗口 / 到期前提醒窗口 / 观察晋升 enforce 的最小样本与拒绝率阈值',
  }),
  defineFamily({
    key: 'auth.risk.thresholds',
    group: 'thresholds',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        failedLoginThreshold: { type: 'number', integer: true, min: 1, max: 100 },
        rateLimitIp1m: { type: 'number', integer: true, min: 1, max: 100000 },
        rateLimitIp5m: { type: 'number', integer: true, min: 1, max: 1000000 },
        rateLimitDevice1m: { type: 'number', integer: true, min: 1, max: 100000 },
        rateLimitUser1m: { type: 'number', integer: true, min: 1, max: 100000 },
        riskLevelHigh: { type: 'number', min: 0, max: 1 },
        riskLevelCritical: { type: 'number', min: 0, max: 1 },
        deviceNewDays: { type: 'number', integer: true, min: 0, max: 365 },
        deviceRecentDays: { type: 'number', integer: true, min: 0, max: 365 },
        userDeviceInactiveDays: { type: 'number', integer: true, min: 1, max: 3650 },
      },
    },
    defaultValue: {
      failedLoginThreshold: 5,
      rateLimitIp1m: 120,
      rateLimitIp5m: 400,
      rateLimitDevice1m: 120,
      rateLimitUser1m: 120,
      riskLevelHigh: 0.6,
      riskLevelCritical: 0.8,
      deviceNewDays: 1,
      deviceRecentDays: 7,
      userDeviceInactiveDays: 30,
    },
    failClosedValue: {
      failedLoginThreshold: 5,
      rateLimitIp1m: 120,
      rateLimitIp5m: 400,
      rateLimitDevice1m: 120,
      rateLimitUser1m: 120,
      riskLevelHigh: 0.6,
      riskLevelCritical: 0.8,
      deviceNewDays: 1,
      deviceRecentDays: 7,
      userDeviceInactiveDays: 30,
    },
    priority: ['policy-center', 'security-constants', 'default'],
    owner: 'security-owner',
    consumers: [
      'SecurityRiskConfigService',
      'SecurityRiskService',
      'SecurityRiskFailedLoginService',
      'SecurityRiskRateService',
      'SecurityRiskDeviceService',
      'SecurityRiskUserDeviceService',
    ],
    editable: true,
    source: 'sys_policy_value / security/risk.config.service.ts defaults',
    observeStrategy: PolicyCenterObserveStrategy.PREVIEW,
    description:
      '失败登录 / 限流 / 风险等级 / 设备新鲜度阈值（observe 仅记录 would_apply / would_deny，安全基准值不变）',
  }),

  defineFamily({
    key: 'auth.session.runtime',
    group: 'session',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        reuseGraceSeconds: { type: 'number', integer: true, min: 0, max: 300 },
        deviceTrustDays: { type: 'number', integer: true, min: 1, max: 365 },
      },
    },
    defaultValue: { reuseGraceSeconds: 10, deviceTrustDays: 30 },
    failClosedValue: { reuseGraceSeconds: 10, deviceTrustDays: 30 },
    constraints: { floor: 'reuseGraceSeconds >= 0 / deviceTrustDays >= 1（代码常量兜底）' },
    priority: ['policy-center', 'default'],
    owner: 'auth-backend-owner',
    consumers: [
      'AuthRefreshSharedService',
      'AuthClientPolicyService',
      'SysUserDeviceRepositoryService',
      'SysUserDeviceSharedService',
    ],
    editable: true,
    source: 'sys_policy_value',
    observeStrategy: PolicyCenterObserveStrategy.PREVIEW,
    description:
      '会话运行期调参：旧 jti 重放宽限（0..300s，默认 10）与设备信任期（1..365 天，默认 30）',
  }),
  defineFamily({
    key: 'auth.event-bus.tunables',
    group: 'observability',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        publishTimeoutMs: { type: 'number', integer: true, min: 1, max: 60000 },
        socketReconcileIntervalMs: { type: 'number', integer: true, min: 5000, max: 3600000 },
      },
    },
    defaultValue: { publishTimeoutMs: 500, socketReconcileIntervalMs: 60000 },
    failClosedValue: { publishTimeoutMs: 500, socketReconcileIntervalMs: 60000 },
    constraints: {
      emergencySwitch: 'AUTH_EVENT_BUS_ENABLED=false（env 回滚本地事件）',
      channel: '由 APP_CACHE_PREFIX 派生，不在策略面',
    },
    priority: ['policy-center', 'default'],
    owner: 'observability-owner',
    consumers: ['AuthEventBusService', 'SocketReconcileService'],
    editable: true,
    source: 'sys_policy_value',
    observeStrategy: PolicyCenterObserveStrategy.PREVIEW,
    description:
      '事件总线运行期调参：publish 超时（1..60000ms，默认 500）与 socket reconcile 周期（5000..3600000ms，默认 60000）',
  }),

  // ── 响应签运行期策略（安全族，恒 enforce，仅追加）────────────────
  defineFamily({
    key: 'auth.response-sign.runtime',
    group: 'security',
    boundaryClass: PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: {
      kind: 'object',
      fields: {
        v3: { type: 'enum', enumValues: ['off', 'prefer'] },
        errorShell: { type: 'boolean' },
        anonymous: { type: 'boolean' },
        signFree: { type: 'boolean' },
        extraPaths: {
          type: 'array',
          items: 'string',
          minItems: 0,
          maxItems: 20,
          // 受控绝对路径：小写 / 无 .. / 无 // / 无 query / 无尾斜杠 / 无通配；≤100 字符。
          itemPattern: /^(?!.*(?:\.\.|\/\/))\/[a-z0-9][a-z0-9._/-]{0,98}[a-z0-9_-]$|^\/[a-z0-9]$/,
        },
      },
      required: ['v3', 'errorShell', 'anonymous', 'signFree', 'extraPaths'],
    },
    // baseline = 当前 v2 行为（新能力全关）。读失败 / 非法值 → failClosedValue = baseline。
    defaultValue: {
      v3: 'off',
      errorShell: false,
      anonymous: false,
      signFree: false,
      extraPaths: [],
    },
    failClosedValue: {
      v3: 'off',
      errorShell: false,
      anonymous: false,
      signFree: false,
      extraPaths: [],
    },
    constraints: {
      floor:
        '共享 RESPONSE_SIGN_WHITELIST 是编译期下界；策略只可追加 extraPaths，不可删除共享白名单',
      killSwitch: 'RESPONSE_SIGN_ENABLED=false（env，bootstrap；不依赖 DB/策略中心）仍为唯一总开关',
      paths:
        'extraPaths 仅匹配 /a 或 /a/... 前缀；只对 accept-v3（X-Response-Sign-Version: 3）的 dual-factor / session-key 成功响应生效',
      scope:
        'errorShell 仅签 4xxxx 安全壳（data===null、无 _devMsg/stack/trace）；anonymous / signFree 仅成功响应',
      env: 'RESPONSE_SIGN_EXTRA_PATHS 保留一个版本（旧行为 / 回滚）；policy extraPaths 仅 accept-v3 生效',
    },
    priority: ['policy-center', 'default'],
    owner: 'security-owner',
    consumers: ['ResponseSignPolicyService', 'WalnutAdminInterceptorResponseSign'],
    editable: true,
    source: 'sys_policy_value (Policy Center sole authority)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description:
      '响应签 v3 灰度与追加范围：v3 协商 / 错误壳 / 匿名与 sign-free 设备绑定 / 追加路径；恒 enforce，无 observe',
  }),

  // ── 限时例外（只读登记）────────────────────────────────────────────────────
  defineFamily({
    key: 'auth.admission-overrides',
    group: 'exceptions',
    boundaryClass: PolicyCenterBoundaryClass.TIME_BOUND_EXCEPTION,
    scopeDimensions: ['method', 'path', 'clientType'],
    valueType: 'array',
    schema: { kind: 'array', items: 'string' },
    defaultValue: [],
    priority: ['code:WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES'],
    owner: 'auth-backend-owner',
    consumers: ['AuthPolicyService.evaluateCap', 'auth-admission-overrides.spec'],
    editable: false,
    source: 'const/app/auth-admission-overrides.ts',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '静态准入 override 登记（owner/reason/expiresAt；到期即失败，不得静默续期）',
  }),

  // ── 应急与启动配置（只读，无秘密值）─────────────────────────────────────────
  defineFamily({
    key: 'auth.bootstrap.admission-mode',
    group: 'bootstrap',
    boundaryClass: PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH,
    scopeDimensions: ['global'],
    valueType: 'enum',
    schema: { kind: 'string', pattern: /^(observe|entry|all|default-deny)$/ },
    defaultValue: 'observe',
    priority: ['env:AUTH_ADMISSION_MODE', 'default'],
    owner: 'auth-backend-owner',
    consumers: ['RealmGuard', 'AuthPolicyService.getAdmissionMode', 'startup gate'],
    editable: false,
    source: 'env AUTH_ADMISSION_MODE',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '全局路由准入 kill switch / 应急兜底（env 唯一真源；生产禁止默认 observe）',
  }),
  defineFamily({
    key: 'auth.bootstrap.allow-observe-in-prod',
    group: 'bootstrap',
    boundaryClass: PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH,
    scopeDimensions: ['global'],
    valueType: 'boolean',
    schema: { kind: 'boolean' },
    defaultValue: false,
    priority: ['env:AUTH_ALLOW_OBSERVE_IN_PROD', 'default'],
    owner: 'auth-backend-owner',
    consumers: ['assertAuthObserveAllowedInProd', 'startup gate'],
    editable: false,
    source: 'env AUTH_ALLOW_OBSERVE_IN_PROD',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '生产 observe 临时豁免（仅显式 1/true；不得长期使用）',
  }),
  defineFamily({
    key: 'auth.bootstrap.env-presence',
    group: 'bootstrap',
    boundaryClass: PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH,
    scopeDimensions: ['global'],
    valueType: 'object',
    schema: { kind: 'object', fields: {} },
    defaultValue: {
      secrets: {
        opaqueSecret: false,
        mfaEncryptionKey: false,
        rtEncryptionKey: false,
        userIdEncryptionKey: false,
        desktopSummaryPrivateKey: false,
      },
      providers: {
        githubClientId: false,
        giteeClientId: false,
        googleClientId: false,
        wechatAppId: false,
      },
    },
    priority: ['env'],
    owner: 'security-owner',
    consumers: ['deployment / startup diagnostics'],
    editable: false,
    source: 'env presence only (never exposes values)',
    observeStrategy: PolicyCenterObserveStrategy.ENFORCE_ONLY,
    description: '密钥 / 供应商 env 存在性（只回布尔，不暴露任何秘密值）',
  }),
])

export const POLICY_FAMILY_BY_KEY: ReadonlyMap<string, IPolicyFamilyDefinition> = new Map(
  POLICY_FAMILIES.map((family) => [family.descriptor.key, family]),
)

export const POLICY_CATALOG_DESCRIPTORS: readonly IWalnutAdminPolicyCenterDescriptor[] =
  POLICY_FAMILIES.map((family) => family.descriptor)

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

export function canonicalPolicyJson(value: unknown): string {
  return stableStringify(value)
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex')
}

export function policyValueHash(value: unknown): string {
  return sha256Hex(stableStringify(value ?? null))
}

/** 目录稳定哈希（描述符顺序 / 字段顺序固定的 canonical JSON） */
export const POLICY_CATALOG_HASH = sha256Hex(
  stableStringify({
    version: POLICY_CENTER_CATALOG_VERSION,
    descriptors: POLICY_CATALOG_DESCRIPTORS,
  }),
)

export function canonicalScopeKey(scope: IWalnutAdminPolicyCenterScope | undefined): string {
  return stableStringify(scope ?? {})
}

export interface IPolicyValidationIssue {
  path: string
  message: string
}

function validateField(
  field: IPolicyFieldSpec,
  value: unknown,
  path: string,
  issues: IPolicyValidationIssue[],
): void {
  if (value === null || value === undefined) {
    if (!field.nullable) issues.push({ path, message: '不能为空' })
    return
  }
  switch (field.type) {
    case 'boolean':
      if (typeof value !== 'boolean') issues.push({ path, message: '必须是布尔值' })
      return
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ path, message: '必须是数字' })
        return
      }
      if (field.integer === true && !Number.isInteger(value)) {
        issues.push({ path, message: '必须是整数' })
      }
      if (field.min !== undefined && value < field.min) {
        issues.push({ path, message: `必须 >= ${field.min}` })
      }
      if (field.max !== undefined && value > field.max) {
        issues.push({ path, message: `必须 <= ${field.max}` })
      }
      return
    case 'string':
      if (typeof value !== 'string') {
        issues.push({ path, message: '必须是字符串' })
        return
      }
      if (field.pattern !== undefined && !field.pattern.test(value)) {
        issues.push({ path, message: '格式非法' })
      }
      return
    case 'enum':
      if (typeof value !== 'string' || !(field.enumValues ?? []).includes(value)) {
        issues.push({ path, message: `必须是 ${(field.enumValues ?? []).join(' / ')} 之一` })
      }
      return
    case 'array':
      if (!Array.isArray(value)) {
        issues.push({ path, message: '必须是数组' })
        return
      }
      if (field.minItems !== undefined && value.length < field.minItems) {
        issues.push({ path, message: `至少 ${field.minItems} 项` })
      }
      if (field.maxItems !== undefined && value.length > field.maxItems) {
        issues.push({ path, message: `最多 ${field.maxItems} 项` })
      }
      if (field.items === 'string' && value.some((item) => typeof item !== 'string')) {
        issues.push({ path, message: '数组元素必须是字符串' })
      } else if (
        field.itemPattern !== undefined &&
        value.some((item) => typeof item === 'string' && !field.itemPattern!.test(item))
      ) {
        issues.push({ path, message: '数组元素格式非法' })
      }
  }
}

export function validatePolicyValue(
  family: IPolicyFamilyDefinition,
  value: unknown,
): IPolicyValidationIssue[] {
  const issues: IPolicyValidationIssue[] = []
  const schema = family.valueSchema

  if (schema.kind === 'client-policy' || schema.kind === 'matrix') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      issues.push({ path: family.descriptor.key, message: '必须是对象 / 矩阵值' })
    }
    return issues
  }

  if (schema.kind === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      issues.push({ path: family.descriptor.key, message: '必须是对象' })
      return issues
    }
    const record = value as Record<string, unknown>
    for (const [fieldKey, field] of Object.entries(schema.fields)) {
      if (Object.hasOwn(record, fieldKey)) {
        validateField(field, record[fieldKey], `${family.descriptor.key}.${fieldKey}`, issues)
      } else if (schema.required !== undefined && schema.required.includes(fieldKey)) {
        issues.push({ path: `${family.descriptor.key}.${fieldKey}`, message: '缺少必填字段' })
      }
    }
    for (const key of Object.keys(record)) {
      if (!Object.hasOwn(schema.fields, key)) {
        issues.push({ path: `${family.descriptor.key}.${key}`, message: '未知字段' })
      }
    }
    return issues
  }

  if (schema.kind === 'number') {
    validateField(
      { type: 'number', integer: schema.integer, min: schema.min, max: schema.max },
      value,
      family.descriptor.key,
      issues,
    )
    return issues
  }
  if (schema.kind === 'boolean') {
    validateField({ type: 'boolean' }, value, family.descriptor.key, issues)
    return issues
  }
  if (schema.kind === 'array') {
    validateField(
      {
        type: 'array',
        items: 'string',
        minItems: schema.minItems,
        maxItems: schema.maxItems,
        ...(schema.itemPattern === undefined ? {} : { itemPattern: schema.itemPattern }),
      },
      value,
      family.descriptor.key,
      issues,
    )
    return issues
  }
  validateField({ type: 'string', pattern: schema.pattern }, value, family.descriptor.key, issues)
  return issues
}

/** 解析旧 app_setting 字符串（兼容 JSON 值 / 裸数字字符串） */
export function parseLegacySettingValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  const trimmed = raw.trim()
  if (trimmed === '') return raw
  try {
    return JSON.parse(trimmed)
  } catch {
    // 历史行可能是裸标量 "0" / "1"（JSON.parse 对 "0" 成功；这里兜底非 JSON）
    return raw
  }
}

/**
 * 安全门控字段：对象部分更新 / 旧值缺失这些字段时必须用 failClosedValue 补齐，
 * 不能按宽松 descriptor 默认值（否则 `{}` / `{"newUserSignup":0}` 会把
 * authEnable 补成 1，重新打开通道）。调参字段（verifyTtl / minSamples 等）仍按
 * descriptor 默认值补齐。
 */
const SECURITY_GATE_FIELDS: ReadonlySet<string> = new Set([
  'authEnable',
  'sendEnable',
  'newUserSignup',
  'register',
  'forget',
  'change',
])

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * 规范化策略族值：按 schema 挑选声明字段并校验；未知字段（如旧 adminSignup）被丢弃。
 * 返回 `{ ok, value, issues }`。
 */
export function normalizeFamilyValue(
  family: IPolicyFamilyDefinition,
  raw: unknown,
): { ok: boolean; value: unknown; issues: IPolicyValidationIssue[] } {
  const parsed = parseLegacySettingValue(raw)
  const schema = family.valueSchema

  if (schema.kind === 'object' && asPlainRecord(parsed) !== null) {
    const record = asPlainRecord(parsed)!
    const defaults = asPlainRecord(family.descriptor.defaultValue) ?? {}
    const failClosedDefaults = asPlainRecord(family.failClosedValue) ?? {}
    const required = new Set(schema.required ?? [])
    const normalized: Record<string, unknown> = {}
    for (const key of Object.keys(schema.fields)) {
      if (Object.hasOwn(record, key)) {
        normalized[key] = record[key]
      } else if (!required.has(key)) {
        // 安全门控字段缺失 → failClosedValue（禁用）；调参字段缺失 → descriptor 默认值。
        const fallback = SECURITY_GATE_FIELDS.has(key) ? failClosedDefaults : defaults
        if (Object.hasOwn(fallback, key)) {
          normalized[key] = fallback[key]
        } else if (Object.hasOwn(defaults, key)) {
          normalized[key] = defaults[key]
        }
      }
    }
    const issues = validatePolicyValue(family, normalized)
    if (issues.length > 0) {
      return { ok: false, value: family.failClosedValue, issues }
    }
    return { ok: true, value: normalized, issues: [] }
  }

  const issues = validatePolicyValue(family, parsed)
  if (issues.length > 0) {
    return { ok: false, value: family.failClosedValue, issues }
  }
  return { ok: true, value: parsed, issues: [] }
}

/** 读取 env-only 族的当前值（bootstrap / cleanup）；不暴露秘密值 */
export function resolveBootstrapEnvFamily(
  key: string,
  read: (configKey: string) => unknown,
): { value: unknown; source: IWalnutAdminPolicyCenterValueSource } | null {
  if (key === 'auth.bootstrap.admission-mode') {
    const raw = read('auth.admission.mode')
    const mode = typeof raw === 'string' ? raw : undefined
    const value =
      mode === 'observe' || mode === 'entry' || mode === 'all' || mode === 'default-deny'
        ? mode
        : 'observe'
    return { value, source: read('auth.admission.explicit') === true ? 'env' : 'default' }
  }
  if (key === 'auth.bootstrap.allow-observe-in-prod') {
    const raw = read('AUTH_ALLOW_OBSERVE_IN_PROD')
    const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    const value = normalized === '1' || normalized === 'true'
    return { value, source: normalized === '' ? 'default' : 'env' }
  }
  if (key === 'auth.bootstrap.env-presence') {
    const present = (value: unknown): boolean =>
      typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null
    return {
      value: {
        secrets: {
          opaqueSecret: present(read('jwt.opaque.secret')),
          mfaEncryptionKey: present(read('crypto.mfaKey')),
          rtEncryptionKey: present(read('crypto.rtKey')),
          userIdEncryptionKey: present(read('crypto.userIdentityKey')),
          desktopSummaryPrivateKey: present(read('auth.desktop.summaryPrivateKey')),
        },
        providers: {
          githubClientId: present(read('auth.github.clientId')),
          giteeClientId: present(read('auth.gitee.clientId')),
          googleClientId: present(read('auth.google.clientId')),
          wechatAppId: present(read('auth.wechat.appId')),
        },
      },
      source: 'env',
    }
  }
  return null
}

export function isPolicyFamilyKey(key: string): boolean {
  return POLICY_FAMILY_BY_KEY.has(key)
}

export function isEditablePolicyFamilyKey(key: string): boolean {
  const family = POLICY_FAMILY_BY_KEY.get(key)
  return family !== undefined && family.valueEditable
}

/** 该族是否允许 preview observe（安全族恒 false，更新 observe 必须被拒绝） */
export function isPreviewObservePolicyFamily(key: string): boolean {
  return POLICY_FAMILY_BY_KEY.get(key)?.observeStrategy === PolicyCenterObserveStrategy.PREVIEW
}

/** 该族是否恒 enforce（安全拒绝路径 / 不变量 / 应急开关） */
export function isEnforceOnlyPolicyFamily(key: string): boolean {
  const family = POLICY_FAMILY_BY_KEY.get(key)
  return family !== undefined && family.observeStrategy === PolicyCenterObserveStrategy.ENFORCE_ONLY
}

export function familyScopeMatches(
  descriptor: IWalnutAdminPolicyCenterDescriptor,
  scope: IWalnutAdminPolicyCenterScope,
): boolean {
  if (descriptor.key === 'auth.client-policy') {
    return (
      typeof scope.realm === 'string' &&
      (RealmList as readonly string[]).includes(scope.realm) &&
      typeof scope.clientType === 'string' &&
      (ClientTypeList as readonly string[]).includes(scope.clientType)
    )
  }
  return Object.keys(scope).length === 0 || descriptor.scopeDimensions.includes('global')
}

export const CLIENT_POLICY_REALM_CLIENT_PAIRS: ReadonlyArray<{
  realm: (typeof RealmList)[number]
  clientType: (typeof ClientTypeList)[number]
}> = RealmList.flatMap((realm) => ClientTypeList.map((clientType) => ({ realm, clientType })))

/** 供测试 / 目录断言：确保所有 clientType / realm 枚举值都有策略覆盖 */
export function assertCatalogCompleteness(): string[] {
  const missing: string[] = []
  for (const key of [
    'auth.realm-policy',
    'auth.realm-security-floor',
    'auth.client-capabilities',
    'auth.carrier-realm-ceiling',
    'auth.login-channel-policy',
    'auth.registration-policy',
    'auth.qr-confirm-matrix',
  ]) {
    if (!POLICY_FAMILY_BY_KEY.has(key)) missing.push(key)
  }
  for (const key of Object.values(ClientType)) {
    if (!(key in CLIENT_CAPABILITIES)) missing.push(`client-capability:${key}`)
  }
  for (const channel of Object.values(LoginChannel)) {
    if (!(channel in LOGIN_CHANNEL_POLICY)) missing.push(`login-channel:${channel}`)
  }
  return missing
}

export { WalnutAdminConstSafeRoleId }
