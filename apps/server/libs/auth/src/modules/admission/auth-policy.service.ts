import type {
  IWalnutAdminConstAppAuthAdmissionMode,
  IWalnutAdminConstAppAuthAdmissionObligations,
} from '@walnut-server/const/app/auth'
import type {
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { IWalnutAdminClientPolicyMeta } from '../client/client-policy.service'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  isWalnutAdminAuthAdmissionMode,
  isWalnutAdminAuthAdmissionObligations,
} from '@walnut-server/const/app/auth'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  resolveWalnutAdminAuthAdmissionOverride,
  shouldSkipWalnutAdminAuthCapForOverride,
} from '@walnut-server/const/app/auth-admission-overrides'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionIdentityRealmConflict,
} from '@walnut-server/exceptions/business/auth'
import {
  ClientType,
  DefaultClientType,
  getRealmByClientType,
  isBrowserClientType,
  Realm,
  Role,
} from '@walnut/contract'
import { AuthClientPolicyService } from '../client/client-policy.service'

/**
 * 准入决策阶段（与 IWalnutAdminAuthDecisionStage 对齐）。
 *
 * K2 只落 entry / access 两个最小决策；K3 追加 obligation（CAP / Sign / MFA /
 * Device / Risk / stepUp）——义务只描述「要不要做」，具体错误码仍由 guard 拥有。
 */
export type WalnutAdminAuthAdmissionStage = 'entry' | 'access' | 'obligation'

/** 准入结论原因（同时作为 observe 指标 `reason` 标签的受控枚举） */
export type WalnutAdminAuthAdmissionReason =
  | 'metadata_missing'
  | 'context_missing'
  | 'not_auth_flow'
  | 'declaration_invalid'
  | 'client_not_allowed'
  | 'realm_not_allowed'
  | 'policy_disabled'
  | 'subject_missing'
  | 'realm_facts_missing'
  | 'realm_inconsistent'
  | 'allowed'

/** 端点准入元数据（K2 由装饰器写入；未声明的 handler 为 null） */
export interface IWalnutAdminAuthAdmissionMetadata {
  realms: readonly IWalnutAdminRealm[]
  clientTypes: readonly IWalnutAdminClientType[]
  authenticatedOnly: boolean
  /** `@AuthFlow` 标记；只有消费声明的匿名入口才参与 entry 判定 */
  authFlow: 'login' | 'refresh' | null
  /** `@Public` 声明的端点：default-deny 下缺 realm/client 不按「缺元数据」拒绝 */
  isPublic?: boolean
}

/** 最小准入决策：`allow=false` 时 `code` 必填（40099 / 40101 / 40121 / 40122） */
export interface IWalnutAdminAuthPolicyDecision {
  allow: boolean
  code?: WalnutAdminAuthAdmissionCode
  reason: WalnutAdminAuthAdmissionReason
}

/** 匿名入口（`@Public` + `@AuthFlow`）的 policy 输入 */
export interface IWalnutAdminAuthEntryPolicyInput {
  declaration: Pick<IWalnutAdminAuthDeclarationFacts, 'clientType' | 'raw' | 'valid'>
  metadata: IWalnutAdminAuthAdmissionMetadata | null
  /**
   * 端策略 status；undefined = 由本 service 解析（K2 起）。
   * null = 显式「尚未解析」（K1 调用方），不据此拒绝。
   */
  policyStatus?: boolean | null
}

/** 已认证访问的 policy 输入（身份一致性先于端点约束） */
export interface IWalnutAdminAuthAccessPolicyInput {
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'realm' | 'clientType'> | null
  realmFacts: Pick<IWalnutAdminAuthRealmFacts, 'consistent'> | null
  metadata: IWalnutAdminAuthAdmissionMetadata | null
  /**
   * `default-deny`（K5）才把缺元数据当 40122；`all` 只记 metadata_missing 放行。
   * 缺省 false（observe / entry / all 的公共默认）。
   */
  failClosedOnMissingMetadata?: boolean
}

/**
 * AT × 会话身份一致性决策输入。比较与旧开关（`AUTH_CLIENT_ENFORCE` /
 * `AUTH_REALM_ENFORCE`）都收在 policy，JWT / WS / 刷新共用同一份判定。
 */
export interface IWalnutAdminAuthIdentityConsistencyInput {
  tokenRealm: IWalnutAdminRealm
  tokenClientType: IWalnutAdminClientType
  sessionRealm: IWalnutAdminRealm
  sessionClientType: IWalnutAdminClientType
  /** `shareToken` 只放宽同 realm 的 ct 不一致 */
  shareAllowed: boolean
}

/** 身份一致性决策（`consistent` 保持 K1 口径：不含 derivedRealm 检查） */
export interface IWalnutAdminAuthIdentityConsistencyDecision {
  consistent: boolean
  derivedRealm: IWalnutAdminRealm
  /** AT × 会话不一致（realm 或 ct） */
  clientMismatch: boolean
  /** 会话 ct 推导的 realm 与会话 realm 不一致 */
  realmMismatch: boolean
  /** 旧开关打开时才拒绝；关闭 = 观察 */
  enforceClient: boolean
  enforceRealm: boolean
}

/**
 * 刷新一致性决策输入（RT 行是权威）。请求声明只在与 RT 行不一致且未
 * shareToken 时参与；realm 由 RT 行 client_type 推导后与行 realm 比较。
 */
export interface IWalnutAdminAuthRefreshPolicyInput {
  rowRealm: IWalnutAdminRealm
  rowClientType: IWalnutAdminClientType
  /** 请求显式声明的端；refresh 控制器不再传（RT 行权威），保留给其它调用方 */
  requestClientType?: IWalnutAdminClientType
  shareAllowed: boolean
}

/** 刷新一致性决策：allow=false 时统一 40121（40102/40123/40124 仍归刷新服务） */
export interface IWalnutAdminAuthRefreshPolicyDecision {
  allow: boolean
  code?: 40121
  clientMismatch: boolean
  realmMismatch: boolean
}

/**
 * 端点义务元数据（guard 用 `Reflector` 读出后作为**入参**传给 policy）。
 *
 * policy 不 import `libs/guards`（依赖只能 guards → auth）：端点敏感度 / step-up 配置
 * 由 guard 侧解析，policy 只消费纯对象，因此可用纯对象单测。
 */
export interface IWalnutAdminAuthEndpointFacts {
  /** 大写 HTTP 谓词 */
  method: string
  /** 运行期 `request.path`（可带全局前缀）或 openapi 形态路径 */
  path: string
  /** `@CapFree` */
  capFree: boolean
  /** `@SignFree` */
  signFree: boolean
  /** `@DeviceFree` */
  deviceFree: boolean
  /** `@MFAFree` */
  mfaFree: boolean
  /** `@NativePreAuth`（native 登录入口免签意图） */
  nativePreAuth: boolean
}

/** 义务决策原因（受控枚举；日志 / 指标标签只从这里取） */
export type WalnutAdminAuthObligationReason =
  | 'allowed'
  | 'endpoint_free'
  | 'postman'
  | 'legacy_client_policy'
  | 'client_policy'
  | 'client_policy_disabled'
  | 'policy_read_failed'
  | 'admin_tier'
  | 'declaration_missing'
  | 'declaration_invalid'
  | 'device_unverified'
  | 'native_pre_auth'
  | 'native_pre_auth_defer'
  | 'native_pre_auth_override'
  | 'native_override_not_matched'
  | 'visitor_exempt'
  | 'anonymous'
  | 'risk_fail_close'
  | 'risk_fail_open'
  | 'step_up_required'
  | 'step_up_not_required'

/** 义务决策的公共形状（`allow=false` 时 `code` 可缺省 —— guard 决定抛哪个受控错误） */
export interface IWalnutAdminAuthObligationDecisionBase {
  allow: boolean
  /** 受控拒绝码；义务决策通常不在这里给（40667 等由 guard 拥有） */
  code?: number
  reason: WalnutAdminAuthObligationReason
  obligations: IWalnutAdminAuthObligation[]
  /** `source:version`（如 `row:7` / `default:0`） */
  policyVersion: string
  stage: 'obligation'
}

/** CAP 义务决策：`requireCap=false` 时 guard 不进入 challenge / token 校验 */
export interface IWalnutAdminAuthCapDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireCap: boolean
  /** 是否要求显式交互（risk recommendation；策略跳过的分支为 false） */
  challenge: boolean
  source:
    | 'endpoint-free'
    | 'postman'
    | 'legacy-client-policy'
    | 'client-policy'
    | 'native-pre-auth'
    | 'native-pre-auth-defer'
    | 'native-override'
    | 'admin-tier'
    | 'policy-failure'
}

/** Sign 义务决策：`mode=session` 表示 native per-session signKey 通道 */
export interface IWalnutAdminAuthSignDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireSign: boolean
  mode: 'anonymous' | 'session'
  source: 'endpoint-free' | 'postman' | 'legacy-client-policy' | 'client-policy' | 'native-pre-auth'
}

/** MFA 义务决策：visitor 豁免只看 effective 集合（且 `requireMfa=false`） */
export interface IWalnutAdminAuthMfaDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireMfa: boolean
  visitorExempt: boolean
}

/** Device 义务决策 */
export interface IWalnutAdminAuthDeviceDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireDevice: boolean
}

/** Risk 义务决策：设备来源 / 降级分级都由 policy 给出结论 */
export interface IWalnutAdminAuthRiskDecision extends IWalnutAdminAuthObligationDecisionBase {
  /** 是否执行风险评估（无设备 + fail-open 时 false） */
  evaluate: boolean
  /** 端点是否 fail-close（guard 在「无设备 / 评估失败」时据此抛 40667） */
  failClose: boolean
}

/** stepUp 义务决策（K3 只落决策，SensitiveGuard 的接线留给 K4） */
export interface IWalnutAdminAuthStepUpDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireStepUp: boolean
  level: number
  operationType: string
}

/** CAP 决策输入 */
export interface IWalnutAdminAuthCapPolicyInput {
  stage: 'pre-auth' | 'post-auth'
  /** post-auth 时来自 AT claim（服务端权威）；pre-auth 为 null */
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
  declaration: IWalnutAdminAuthDeclarationFacts | null
  /** DeviceGuard 写下的 `context.device.verified`；`@DeviceFree` 恒 false */
  deviceVerified: boolean
  /**
   * 请求是否携带 `Authorization`（pre-auth 阶段无法验签，只作为「这是已登录请求」的
   * 信号）。**只用于把 CAP 义务推迟到 post-auth**：非 Public 端点由 JWT 先拒绝无效 AT，
   * 有效 AT 由 post-auth CAP 按 AT `ct` 策略判定；不用于匿名 Public 端点。
   */
  hasAccessToken?: boolean
  endpoint: Pick<IWalnutAdminAuthEndpointFacts, 'method' | 'path' | 'capFree'> & {
    /** 端点是否是 `@Public`（pre-auth CAP 只对匿名可达面生效） */
    isPublic?: boolean
  }
  isPostman: boolean
}

/** Sign 决策输入 */
export interface IWalnutAdminAuthSignPolicyInput {
  stage: 'pre-auth' | 'post-auth'
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
  declaration: IWalnutAdminAuthDeclarationFacts | null
  endpoint: Pick<IWalnutAdminAuthEndpointFacts, 'signFree' | 'nativePreAuth'>
  isPostman: boolean
}

/** MFA 决策输入（`effectiveRoleNames=null` 表示 memo 失败，fail-closed 不豁免） */
export interface IWalnutAdminAuthMfaPolicyInput {
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
  /** memo 的 effective 角色集合；null = 失败，禁止回退 AT 快照 */
  effectiveRoleNames: readonly string[] | null
  endpoint: Pick<IWalnutAdminAuthEndpointFacts, 'mfaFree'>
}

/** Device 决策输入 */
export interface IWalnutAdminAuthDevicePolicyInput {
  stage: 'pre-auth' | 'post-auth'
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
  declaration: IWalnutAdminAuthDeclarationFacts | null
  endpoint: Pick<IWalnutAdminAuthEndpointFacts, 'deviceFree'>
}

/** Risk 决策输入（`sensitivity` 由 guard 的 risk.sensitivity 真源解析后传入） */
export interface IWalnutAdminAuthRiskPolicyInput {
  method: string
  path: string
  /** 已验证的设备事实（context.device）；null = 无 */
  device: Pick<IWalnutAdminAuthDeviceFacts, 'deviceId' | 'verified'> | null
  /** 端点敏感度（guard 侧真源） */
  sensitivity: 'fail-close' | 'fail-open'
}

/** stepUp 决策输入（端点声明由 SensitiveGuard 自己的元数据传入；K3 不接线） */
export interface IWalnutAdminAuthStepUpPolicyInput {
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'userId'> | null
  endpoint: { level: number; operationType: string } | null
}

function obligationBase(
  reason: WalnutAdminAuthObligationReason,
  obligations: IWalnutAdminAuthObligation[],
  policyVersion: string,
): IWalnutAdminAuthObligationDecisionBase {
  return {
    allow: true,
    reason,
    obligations,
    policyVersion,
    stage: 'obligation',
  }
}

function policyVersionOf(meta: {
  source: IWalnutAdminClientPolicySource
  version: number
}): string {
  return `${meta.source}:${meta.version}`
}

/** effective 角色集合是否**恰好只有** visitor（空集合不算 —— fail-closed） */
function isVisitorOnlyRoleSet(roleNames: readonly string[] | null): boolean {
  if (roleNames === null || roleNames.length === 0) {
    return false
  }

  return roleNames.every((roleName) => roleName === Role.VISITOR)
}

function allow(reason: WalnutAdminAuthAdmissionReason): IWalnutAdminAuthPolicyDecision {
  return { allow: true, reason }
}

function deny(
  code: WalnutAdminAuthAdmissionCode,
  reason: WalnutAdminAuthAdmissionReason,
): IWalnutAdminAuthPolicyDecision {
  return { allow: false, code, reason }
}

/**
 * 准入 PDP（Policy Decision Point）。
 * 只做 realm / clientType / 声明合法性 / 端策略 status 决策，不验证 JWT / 会话 / av；
 * 不 import guards（依赖只能 guards → auth），RealmGuard 与刷新入口共用本 service。
 * K1 的决策不产生拒绝；K2 由 RealmGuard 在 `AUTH_ADMISSION_MODE=entry` 时对
 * `@AuthFlow('login')` 匿名入口执行 40099 / 40122；K3 才追加 CAP / Sign / MFA 义务。
 */
@Injectable()
export class AuthPolicyService {
  private readonly logger = new Logger(AuthPolicyService.name)

  constructor(
    // ConfigService 是 @Global provider；纯单测可缺省（默认 observe）
    @Optional() private readonly configService?: ConfigService,
    // 端策略解析器：只读 status，不做准入判定。纯单测可缺省（policyStatus 不参与拒绝）
    @Optional() private readonly clientPolicyService?: AuthClientPolicyService,
  ) {}

  /**
   * 当前路由准入模式。读取口径：`auth.admission.mode`（由 buildAuthConfig 解析）。
   * - 未装配 ConfigService / 未配置 / 脏值 → `observe`（K2 的硬默认，禁止从旧开关推导）；
   * - `entry` 才在 RealmGuard 里产生 enforce；`all` / `default-deny` 留给 K4 / K5。
   */
  getAdmissionMode(): IWalnutAdminConstAppAuthAdmissionMode {
    const raw = this.configService?.get<string>('auth.admission.mode')
    if (isWalnutAdminAuthAdmissionMode(raw)) {
      return raw
    }

    if (raw !== undefined && raw !== null) {
      // config schema 已在启动期拦脏值；这里只是防御性兜底，不静默升级成 enforce。
      this.logger.warn(
        `[AuthAdmission] unknown AUTH_ADMISSION_MODE='${String(raw)}', fallback=observe`,
      )
    }

    return 'observe'
  }

  /** 旧 `AUTH_REALM_ENFORCE`：登录 realm 一致性 / 会话 realm 推导是否强制 */
  isRealmEnforced(): boolean {
    return this.configService?.get<boolean>('auth.client.realmEnforce') === true
  }

  /** 旧 `AUTH_CLIENT_ENFORCE`：AT × 会话 realm/ct 一致性是否强制 */
  isClientEnforced(): boolean {
    return this.configService?.get<boolean>('auth.client.clientEnforce') === true
  }

  /**
   * 旧开关是否仍强制身份一致性（K4 `all` 不覆盖它们 —— 运维切 0 仍是 kill switch）。
   * 任一打开就按强制处理；两者都关 = 40121 只观察。
   */
  isIdentityConsistencyEnforced(): boolean {
    return this.isRealmEnforced() || this.isClientEnforced()
  }

  /**
   * 登录身份解析点（OTP / password / wechat 在自动注册之前）：
   * 用户行 realm × 入口 realm 不一致时抛 40121（B2 的 40137 落地后由这里换码）。
   * 旧 `AUTH_REALM_ENFORCE` 关闭时只观察（K6 前始终是 kill switch）。
   */
  assertLoginIdentity(input: {
    userRealm: IWalnutAdminRealm
    entryRealm: IWalnutAdminRealm
    userId?: string
    clientType?: IWalnutAdminClientType | null
  }): void {
    if (input.userRealm === input.entryRealm) {
      return
    }

    const detail =
      `login realm mismatch: userId=${input.userId ?? 'unknown'}, ` +
      `entryRealm=${input.entryRealm}, userRealm=${input.userRealm}, ` +
      `clientType=${input.clientType ?? 'undeclared'}`

    if (!this.isRealmEnforced()) {
      this.logger.warn(`[AuthRealmObserve] ${detail}`)
      return
    }

    this.logger.warn(`Login denied by auth.client.realmEnforce: ${detail}`)
    throw new WalnutAdminExceptionClientMismatch()
  }

  /**
   * 登录身份解析点（OTP / password 在自动注册之前）：用户行 realm × 入口 realm 不一致
   * → **40137**（无条件，不看 `AUTH_REALM_ENFORCE`）。本方法是主判定；`assertLoginIdentity`
   * 只留给 generateAuthTokens 的纵深断言（40121）与 legacy 微信链。
   * 日志只打 userId / realm / clientType（受控枚举），不落手机号 / 邮箱原文。
   */
  assertLoginEntryRealm(input: {
    userRealm: IWalnutAdminRealm
    entryRealm: IWalnutAdminRealm
    userId?: string
    clientType?: IWalnutAdminClientType | null
  }): void {
    if (input.userRealm === input.entryRealm) {
      return
    }

    this.logger.warn(
      `[AuthIdentityRealm] login denied: userId=${input.userId ?? 'unknown'}, ` +
        `entryRealm=${input.entryRealm}, userRealm=${input.userRealm}, ` +
        `clientType=${input.clientType ?? 'undeclared'}`,
    )

    throw new WalnutAdminExceptionIdentityRealmConflict()
  }

  /**
   * AT × 会话身份一致性（JWT / WS 共用）。比较本身与旧开关判定都在这里，
   * 调用方只按 `enforceClient` / `enforceRealm` 抛 40121，不再各写一套。
   */
  evaluateIdentityConsistency(
    input: IWalnutAdminAuthIdentityConsistencyInput,
  ): IWalnutAdminAuthIdentityConsistencyDecision {
    const clientMismatch =
      input.tokenRealm !== input.sessionRealm ||
      (input.tokenClientType !== input.sessionClientType && !input.shareAllowed)
    const derivedRealm = getRealmByClientType(input.sessionClientType)
    const realmMismatch = derivedRealm !== input.sessionRealm

    return {
      // K1 口径：shareToken 只放宽同 realm 的 ct；realm 相等是硬条件
      consistent: !clientMismatch,
      derivedRealm,
      clientMismatch,
      realmMismatch,
      enforceClient: clientMismatch && this.isClientEnforced(),
      enforceRealm: realmMismatch && this.isRealmEnforced(),
    }
  }

  /**
   * 刷新一致性（RT 行权威）。请求声明只在与行不一致且未 shareToken 时参与；
   * 行 realm 与行 client_type 推导 realm 不一致由旧 `AUTH_REALM_ENFORCE` 控制。
   * 40121 owner 仍是刷新 policy；40102/40123/40124 留在刷新服务。
   */
  evaluateRefresh(
    input: IWalnutAdminAuthRefreshPolicyInput,
  ): IWalnutAdminAuthRefreshPolicyDecision {
    const clientMismatch =
      input.requestClientType !== undefined &&
      input.requestClientType !== input.rowClientType &&
      !input.shareAllowed
    const realmMismatch = getRealmByClientType(input.rowClientType) !== input.rowRealm

    if (clientMismatch && this.isClientEnforced()) {
      return { allow: false, code: 40121, clientMismatch, realmMismatch }
    }

    if (realmMismatch && this.isRealmEnforced()) {
      return { allow: false, code: 40121, clientMismatch, realmMismatch }
    }

    return { allow: true, clientMismatch, realmMismatch }
  }

  /**
   * 匿名入口准入：声明合法 → 端允许集 → 推导 realm → 端策略；未声明按 admin-web。
   * 非 @AuthFlow 的 Public 不判定（not_auth_flow）；refresh 的 metadata 由刷新入口消费。
   */
  async evaluateEntry(
    input: IWalnutAdminAuthEntryPolicyInput,
  ): Promise<IWalnutAdminAuthPolicyDecision> {
    const { metadata } = input

    if (metadata === null) {
      // 未声明元数据：K2 只记录，不拒绝（K3.5 才回填、K4 才接管全量）。
      return allow('metadata_missing')
    }

    if (metadata.authFlow === null) {
      return allow('not_auth_flow')
    }

    // 40099 只对**消费声明的入口**产生：端点声明了 clientType 白名单，声明却非法。
    if (metadata.clientTypes.length > 0 && !input.declaration.valid) {
      return deny(40099, 'declaration_invalid')
    }

    const declaredClientType = input.declaration.clientType ?? DefaultClientType

    if (metadata.clientTypes.length > 0 && !metadata.clientTypes.includes(declaredClientType)) {
      return deny(40122, 'client_not_allowed')
    }

    // realm 只由服务端签发的 clientType 推导；请求声明本身不是身份（I3 / I4）。
    const declaredRealm = getRealmByClientType(declaredClientType)
    if (metadata.realms.length > 0 && !metadata.realms.includes(declaredRealm)) {
      return deny(40122, 'realm_not_allowed')
    }

    // 端策略 status：调用方显式给值优先（例如 K2 只 enforce 时解析一次）；
    // undefined 才由本 service 解析，null 表示「尚未解析」，不据此拒绝。
    const policyStatus =
      input.policyStatus === undefined
        ? await this.resolveEntryPolicyStatus(declaredClientType)
        : input.policyStatus

    if (policyStatus === false) {
      return deny(40122, 'policy_disabled')
    }

    return allow('allowed')
  }

  /**
   * 已认证访问准入（K2 仍是 observe）：身份一致性先于路由约束（I2）。
   * 先 `realmFacts.consistent`，再看端点 realm / clientType 允许集；
   * 40121 owner 仍是 JWT，本方法只产出决策、不抛错。
   */
  evaluateAccess(input: IWalnutAdminAuthAccessPolicyInput): IWalnutAdminAuthPolicyDecision {
    if (input.subject === null) {
      return deny(40101, 'subject_missing')
    }

    if (input.realmFacts === null) {
      return deny(40101, 'realm_facts_missing')
    }

    if (!input.realmFacts.consistent) {
      return deny(40121, 'realm_inconsistent')
    }

    const { metadata } = input

    if (metadata === null) {
      // K4 `all`：缺元数据只记 metadata_missing 并放行；K5 `default-deny` 才 40122。
      return input.failClosedOnMissingMetadata === true
        ? deny(40122, 'metadata_missing')
        : allow('metadata_missing')
    }

    if (metadata.realms.length > 0 && !metadata.realms.includes(input.subject.realm)) {
      return deny(40122, 'realm_not_allowed')
    }

    if (
      metadata.clientTypes.length > 0 &&
      !metadata.clientTypes.includes(input.subject.clientType)
    ) {
      return deny(40122, 'client_not_allowed')
    }

    return allow('allowed')
  }

  /**
   * 义务决策模式（K3）。读取口径：`auth.admission.obligations`。
   * - 未装配 ConfigService / 未配置 / 脏值 → `legacy`（K3 硬默认，禁止从 mode / 旧开关推导）；
   * - `legacy`：guard 行为与 K2 及以前完全一致（policy 方法复刻旧分支，供对比）；
   * - `policy`：guard 消费本服务的 decision（native 预认证 CAP / `@NativePreAuth`）。
   */
  getObligationsMode(): IWalnutAdminConstAppAuthAdmissionObligations {
    const raw = this.configService?.get<string>('auth.admission.obligations')
    if (isWalnutAdminAuthAdmissionObligations(raw)) {
      return raw
    }

    if (raw !== undefined && raw !== null) {
      this.logger.warn(
        `[AuthAdmission] unknown AUTH_ADMISSION_OBLIGATIONS='${String(raw)}', fallback=legacy`,
      )
    }

    return 'legacy'
  }

  /**
   * CAP 义务（pre-auth 按声明 / post-auth 按 AT ct）。
   * legacy 复刻旧 CapGuard 端策略；policy 追加 native 四条件 + 静态 override，
   * 其余（admin / admin-mobile / 未声明 / 读失败）一律按 admin-web 最严档位。
   * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md §1.5.3
   */
  async evaluateCap(input: IWalnutAdminAuthCapPolicyInput): Promise<IWalnutAdminAuthCapDecision> {
    const mode = this.getObligationsMode()

    if (input.endpoint.capFree) {
      return this.capDecision(false, 'endpoint-free', 'endpoint_free')
    }

    if (input.isPostman) {
      return this.capDecision(false, 'postman', 'postman')
    }

    if (mode === 'legacy') {
      const clientType =
        input.stage === 'post-auth' && input.subject !== null
          ? input.subject.clientType
          : DefaultClientType
      const meta = await this.readPolicyMeta(clientType)

      // legacy 复刻旧 guard：读表失败时 `AuthClientPolicyService` 已回落内置默认，
      // 旧行为据此判定（零行为变化）；policy 模式才把 readFailed 当 fail-closed。
      if (meta !== null) {
        const { policy } = meta.meta
        if (policy.status && !policy.requireCap) {
          return this.capDecision(
            false,
            'legacy-client-policy',
            'legacy_client_policy',
            policyVersionOf(meta.meta),
          )
        }

        return this.capDecision(
          true,
          'legacy-client-policy',
          policy.status ? 'client_policy' : 'client_policy_disabled',
          policyVersionOf(meta.meta),
        )
      }

      // 策略服务不可用：旧 guard 同样不跳过（fail-closed）。
      return this.capDecision(true, 'policy-failure', 'policy_read_failed')
    }

    // ── policy 模式 ──────────────────────────────────────────────────────────
    const declaredClientType = input.declaration?.clientType ?? null
    const declarationValid = input.declaration?.valid ?? true
    const nativeDeclared =
      declaredClientType !== null && declarationValid && !isBrowserClientType(declaredClientType)
    const declaredRealm =
      declaredClientType === null ? null : getRealmByClientType(declaredClientType)

    // 2. 静态 override：端点 + 声明端 + 设备 + 策略四组条件（admin-mobile 只有
    //    被显式列进 clientTypes 才可能通过）。
    const override = resolveWalnutAdminAuthAdmissionOverride(
      input.endpoint.method,
      input.endpoint.path,
    )

    if (
      nativeDeclared &&
      declaredClientType !== null &&
      override !== undefined &&
      override.nativeCapExempt &&
      override.clientTypes.includes(declaredClientType) &&
      isWalnutAdminAuthAdmissionOverrideActive(override)
    ) {
      const meta = await this.readPolicyMeta(declaredClientType)
      const skipped =
        meta !== null &&
        shouldSkipWalnutAdminAuthCapForOverride({
          entry: override,
          declaredClientType,
          declarationValid,
          declaredRealm: declaredRealm ?? Realm.ADMIN,
          deviceVerified: input.deviceVerified,
          policyStatus: meta.meta.policy.status,
          policyRequiresCap: meta.meta.policy.requireCap,
          policyReadFailed: meta.meta.readFailed,
        })

      if (skipped && meta !== null) {
        return this.capDecision(
          false,
          'native-override',
          'native_pre_auth_override',
          policyVersionOf(meta.meta),
        )
      }
    }

    // 2'. 已带 AT 的 admin-mobile 请求（非 Public）：pre-auth CAP 推迟到 post-auth。
    // 无效 AT 由 JWT 先 40101；有效 AT 由 post-auth 按 AT ct 策略判定；Public 入口仍走静态 override。
    // LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
    if (
      input.stage === 'pre-auth' &&
      input.hasAccessToken === true &&
      input.endpoint.isPublic === false &&
      nativeDeclared &&
      declaredClientType === ClientType.ADMIN_MOBILE &&
      input.deviceVerified
    ) {
      const meta = await this.readPolicyMeta(ClientType.ADMIN_MOBILE)

      if (
        meta !== null &&
        meta.meta.readFailed === false &&
        meta.meta.policy.status &&
        !meta.meta.policy.requireCap
      ) {
        return this.capDecision(
          false,
          'native-pre-auth-defer',
          'native_pre_auth_defer',
          policyVersionOf(meta.meta),
        )
      }
    }

    // 3'. post-auth：AT `ct` 是服务端签发值，按该端策略（与旧行为一致）。
    if (input.stage === 'post-auth' && input.subject !== null) {
      const meta = await this.readPolicyMeta(input.subject.clientType)

      if (
        meta !== null &&
        meta.meta.readFailed === false &&
        meta.meta.policy.status &&
        !meta.meta.policy.requireCap
      ) {
        return this.capDecision(false, 'client-policy', 'client_policy', policyVersionOf(meta.meta))
      }

      return this.capDecision(
        true,
        meta !== null && meta.meta.readFailed ? 'policy-failure' : 'client-policy',
        meta !== null && meta.meta.readFailed
          ? 'policy_read_failed'
          : meta !== null && !meta.meta.policy.status
            ? 'client_policy_disabled'
            : 'client_policy',
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    // 3. native 预认证四条件（realm floor = app 先行）。
    if (nativeDeclared && declaredClientType !== null && declaredRealm === Realm.APP) {
      if (!input.deviceVerified) {
        return this.capDecision(true, 'admin-tier', 'device_unverified')
      }

      const meta = await this.readPolicyMeta(declaredClientType)

      if (meta !== null && meta.meta.readFailed === false) {
        if (meta.meta.policy.status && !meta.meta.policy.requireCap) {
          return this.capDecision(
            false,
            'native-pre-auth',
            'native_pre_auth',
            policyVersionOf(meta.meta),
          )
        }

        return this.capDecision(
          true,
          meta.meta.policy.status ? 'client-policy' : 'admin-tier',
          meta.meta.policy.status ? 'client_policy' : 'client_policy_disabled',
          policyVersionOf(meta.meta),
        )
      }

      return this.capDecision(true, 'policy-failure', 'policy_read_failed')
    }

    // 4. 其余声明按 admin-web 最严档位（admin-mobile 不得靠 realm floor 降档）。
    const adminWeb = await this.readPolicyMeta(DefaultClientType)

    if (adminWeb !== null && adminWeb.meta.readFailed === false) {
      if (adminWeb.meta.policy.status && !adminWeb.meta.policy.requireCap) {
        // 运维显式把 admin-web 的 require_cap 关掉时，admin 档位本身就不要求 CAP。
        return this.capDecision(false, 'admin-tier', 'admin_tier', policyVersionOf(adminWeb.meta))
      }

      return this.capDecision(
        true,
        'admin-tier',
        adminWeb.meta.policy.status ? 'admin_tier' : 'client_policy_disabled',
        policyVersionOf(adminWeb.meta),
      )
    }

    return this.capDecision(true, 'policy-failure', 'policy_read_failed')
  }

  /**
   * Sign 义务：`@SignFree` / Postman 跳过；policy 模式下 `@NativePreAuth` 的
   * native 登录入口 pre-auth 免签，登录后 native 仍要 `mode=session`（signKey）。
   * 策略读失败不跳过（fail-closed）。
   */
  async evaluateSign(
    input: IWalnutAdminAuthSignPolicyInput,
  ): Promise<IWalnutAdminAuthSignDecision> {
    if (input.endpoint.signFree) {
      return this.signDecision(false, 'endpoint-free', 'endpoint_free')
    }

    if (input.isPostman) {
      return this.signDecision(false, 'postman', 'postman')
    }

    const mode = this.getObligationsMode()

    if (mode === 'legacy') {
      const clientType =
        input.stage === 'post-auth' && input.subject !== null
          ? input.subject.clientType
          : DefaultClientType
      const meta = await this.readPolicyMeta(clientType)

      // legacy 复刻旧 guard：读表失败时按 `AuthClientPolicyService` 的内置默认
      // 判定（零行为变化）；policy 模式才把 readFailed 当 fail-closed。
      if (meta !== null && meta.meta.policy.status && !meta.meta.policy.requireSign) {
        return this.signDecision(
          false,
          'legacy-client-policy',
          'legacy_client_policy',
          isBrowserClientType(clientType) ? 'anonymous' : 'session',
          policyVersionOf(meta.meta),
        )
      }

      return this.signDecision(
        true,
        'legacy-client-policy',
        'allowed',
        isBrowserClientType(clientType) ? 'anonymous' : 'session',
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    // policy 模式：native 登录入口按 @NativePreAuth 免签（只对非浏览器声明端）。
    if (
      input.stage === 'pre-auth' &&
      input.endpoint.nativePreAuth &&
      input.declaration !== null &&
      input.declaration.valid &&
      input.declaration.clientType !== null &&
      !isBrowserClientType(input.declaration.clientType)
    ) {
      return this.signDecision(false, 'native-pre-auth', 'native_pre_auth')
    }

    const clientType =
      input.stage === 'post-auth' && input.subject !== null
        ? input.subject.clientType
        : DefaultClientType
    const meta = await this.readPolicyMeta(clientType)
    const signMode: 'anonymous' | 'session' = isBrowserClientType(clientType)
      ? 'anonymous'
      : 'session'

    if (
      meta !== null &&
      meta.meta.readFailed === false &&
      meta.meta.policy.status &&
      !meta.meta.policy.requireSign
    ) {
      return this.signDecision(
        false,
        'client-policy',
        'client_policy',
        signMode,
        policyVersionOf(meta.meta),
      )
    }

    return this.signDecision(
      true,
      'client-policy',
      meta !== null && meta.meta.readFailed ? 'policy_read_failed' : 'allowed',
      signMode,
      meta === null ? undefined : policyVersionOf(meta.meta),
    )
  }

  /**
   * MFA 义务：visitor 豁免只看 `AuthContextMemo` 的 effective 集合是否**恰为**
   * visitor（`null` = memo 失败 → 不豁免，禁止回退 AT 快照）；`require_mfa=true`
   * 的端另行取消豁免。
   */
  async evaluateMfa(input: IWalnutAdminAuthMfaPolicyInput): Promise<IWalnutAdminAuthMfaDecision> {
    if (input.endpoint.mfaFree) {
      return this.mfaDecision(false, false, 'endpoint_free')
    }

    if (input.subject === null) {
      return this.mfaDecision(false, false, 'anonymous')
    }

    const meta = await this.readPolicyMeta(input.subject.clientType)
    // 读失败 / 未装配保持基线（requireMfa=false），与旧 guard 的 catch 口径一致：
    // 「策略服务抖动」不因策略新增 MFA 要求；账号级 MFA 仍按下方 guard 逻辑执行。
    const requireMfa =
      meta !== null
        ? meta.meta.readFailed === false && meta.meta.policy.status && meta.meta.policy.requireMfa
        : false

    const visitorExempt = !requireMfa && isVisitorOnlyRoleSet(input.effectiveRoleNames)

    return this.mfaDecision(
      requireMfa,
      visitorExempt,
      visitorExempt ? 'visitor_exempt' : 'allowed',
      meta === null ? undefined : policyVersionOf(meta.meta),
    )
  }

  /** Device 义务：`@DeviceFree` 跳过；策略读失败 / status=false / require_device=true → 要求设备。 */
  async evaluateDevice(
    input: IWalnutAdminAuthDevicePolicyInput,
  ): Promise<IWalnutAdminAuthDeviceDecision> {
    if (input.endpoint.deviceFree) {
      return this.deviceDecision(false, 'endpoint_free')
    }

    const clientType =
      input.stage === 'post-auth' && input.subject !== null
        ? input.subject.clientType
        : DefaultClientType
    const meta = await this.readPolicyMeta(clientType)

    if (meta !== null && meta.meta.readFailed === false) {
      if (meta.meta.policy.status && !meta.meta.policy.requireDevice) {
        return this.deviceDecision(false, 'client_policy', policyVersionOf(meta.meta))
      }

      return this.deviceDecision(
        true,
        meta.meta.policy.status ? 'client_policy' : 'client_policy_disabled',
        policyVersionOf(meta.meta),
      )
    }

    return this.deviceDecision(true, 'policy_read_failed')
  }

  /**
   * Risk 义务：设备事实优先读 `context.device`（已验证）；无设备时按端点敏感度
   * 决定 fail-close / fail-open。`@DeviceFree` 的 header 设备只当评分输入 —— 由 guard
   * 传入的 `device` 字段已经区分 verified，policy 不自行信任 header。
   */
  evaluateRisk(input: IWalnutAdminAuthRiskPolicyInput): IWalnutAdminAuthRiskDecision {
    const failClose = input.sensitivity === 'fail-close'
    // 设备事实只要求「有 deviceId」：`context.device`（已验证）优先，`@DeviceFree` /
    // `require_device=false` 时的 header 设备只作为**评分输入**，不在 Risk 里升级成
    // 已验证身份（`verified` 只用于审计，不参与 allow/deny）。
    const hasDevice = input.device !== null && input.device.deviceId !== ''

    if (!hasDevice) {
      return {
        ...obligationBase(failClose ? 'risk_fail_close' : 'risk_fail_open', [], 'n/a'),
        allow: !failClose,
        evaluate: false,
        failClose,
      }
    }

    return {
      ...obligationBase('allowed', [], 'n/a'),
      allow: true,
      evaluate: true,
      failClose,
    }
  }

  /** stepUp 义务决策（K3 只提供纯决策；SensitiveGuard 接线留 K4）。 */
  evaluateStepUp(input: IWalnutAdminAuthStepUpPolicyInput): IWalnutAdminAuthStepUpDecision {
    if (input.subject === null || input.endpoint === null) {
      return {
        ...obligationBase('step_up_not_required', [], 'n/a'),
        allow: true,
        requireStepUp: false,
        level: 0,
        operationType: '',
      }
    }

    return {
      ...obligationBase(
        'step_up_required',
        [
          {
            type: 'stepUp',
            level: input.endpoint.level,
            operationType: input.endpoint.operationType,
          },
        ],
        'n/a',
      ),
      allow: true,
      requireStepUp: true,
      level: input.endpoint.level,
      operationType: input.endpoint.operationType,
    }
  }

  private capDecision(
    requireCap: boolean,
    source: IWalnutAdminAuthCapDecision['source'],
    reason: WalnutAdminAuthObligationReason,
    policyVersion = 'n/a',
  ): IWalnutAdminAuthCapDecision {
    const obligations: IWalnutAdminAuthObligation[] = requireCap
      ? [{ type: 'cap', challenge: false }]
      : []

    return {
      ...obligationBase(reason, obligations, policyVersion),
      requireCap,
      challenge: false,
      source,
    }
  }

  private signDecision(
    requireSign: boolean,
    source: IWalnutAdminAuthSignDecision['source'],
    reason: WalnutAdminAuthObligationReason,
    mode: 'anonymous' | 'session' = 'anonymous',
    policyVersion = 'n/a',
  ): IWalnutAdminAuthSignDecision {
    const obligations: IWalnutAdminAuthObligation[] = requireSign ? [{ type: 'sign', mode }] : []

    return {
      ...obligationBase(reason, obligations, policyVersion),
      requireSign,
      mode,
      source,
    }
  }

  private mfaDecision(
    requireMfa: boolean,
    visitorExempt: boolean,
    reason: WalnutAdminAuthObligationReason,
    policyVersion = 'n/a',
  ): IWalnutAdminAuthMfaDecision {
    return {
      ...obligationBase(reason, requireMfa ? [{ type: 'mfa' }] : [], policyVersion),
      requireMfa,
      visitorExempt,
    }
  }

  private deviceDecision(
    requireDevice: boolean,
    reason: WalnutAdminAuthObligationReason,
    policyVersion = 'n/a',
  ): IWalnutAdminAuthDeviceDecision {
    return {
      ...obligationBase(reason, requireDevice ? [{ type: 'device' }] : [], policyVersion),
      requireDevice,
    }
  }

  /** 读策略元数据；未装配 / 抛错 → null（调用方按 fail-closed 处理） */
  private async readPolicyMeta(
    clientType: IWalnutAdminClientType,
  ): Promise<{ meta: IWalnutAdminClientPolicyMeta } | null> {
    if (this.clientPolicyService === undefined) {
      return null
    }

    try {
      return { meta: await this.clientPolicyService.resolveWithMeta(clientType) }
    } catch (error) {
      this.logger.warn(
        `[AuthAdmission] client policy meta read failed for clientType=${clientType}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
      return null
    }
  }

  /**
   * 入口端策略 status。读取失败 / 未装配策略解析器 → undefined（不据此拒绝）。
   * `AuthClientPolicyService` 自身已有「行 > env > 默认 + 读失败回落默认」的兜底，
   * 所以这里的 catch 只防装配错误，不改变既有登录链的可用性语义。
   */
  private async resolveEntryPolicyStatus(
    clientType: IWalnutAdminClientType,
  ): Promise<boolean | undefined> {
    if (this.clientPolicyService === undefined) {
      return undefined
    }

    try {
      const policy = await this.clientPolicyService.resolveByClientType(clientType)
      return policy.status
    } catch (error) {
      this.logger.warn(
        `[AuthAdmission] client policy read failed for clientType=${clientType}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }
}
