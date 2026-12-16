import type { IWalnutAdminConstAppAuthAdmissionMode } from '@walnut-server/const/app/auth'
import type {
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { IWalnutAdminClientPolicyMeta } from '../client/client-policy.service'
import type {
  IWalnutAdminAuthRegistrationDecision,
  IWalnutAdminAuthResolverPolicyInput,
} from './auth-policy.resolver'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { isWalnutAdminAuthAdmissionMode } from '@walnut-server/const/app/auth'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  resolveWalnutAdminAuthAdmissionOverrides,
  shouldSkipWalnutAdminAuthCapForOverride,
} from '@walnut-server/const/app/auth-admission-overrides'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionIdentityRealmConflict,
} from '@walnut-server/exceptions/business/auth'
import {
  assertCarrierAllowsRealm,
  CARRIER_REALM_CEILING,
  DefaultClientType,
  getCarrierCapabilities,
  getRealmByClientType,
  isBrowserCapability,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  LoginChannel,
  Realm,
  WalnutAdminRealmNotAllowedError,
} from '@walnut/contract'
import { AuthClientPolicyService } from '../client/client-policy.service'
import {
  resolveEntryRealmPolicyDecision,
  resolveLoginEntry,
  resolveMfaDecision,
  resolveObligationDecision,
  resolveRegistration,
  resolveSignChannelMode,
  toPolicySnapshot,
} from './auth-policy.resolver'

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
  | 'policy_read_failed'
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
 * AT × 会话身份一致性决策输入。比较收在 policy，JWT / WS / 刷新共用同一份判定；
 * K6 起不一致一律 40121（不再有 kill switch）。
 */
export interface IWalnutAdminAuthIdentityConsistencyInput {
  tokenRealm: IWalnutAdminRealm
  tokenClientType: IWalnutAdminClientType
  sessionRealm: IWalnutAdminRealm
  sessionClientType: IWalnutAdminClientType
  /** `shareToken` 只放宽同 realm 的 ct 不一致 */
  shareAllowed: boolean
}

/**
 * 身份一致性决策（K7a）：AT × 会话的 realm / clientType 相等，且两侧的
 * `(realm, clientType)` 都被载体画像允许。realm 权威是账号本身，不再有
 * 「clientType 推导 realm」的第三比较项。
 */
export interface IWalnutAdminAuthIdentityConsistencyDecision {
  consistent: boolean
  /** AT × 会话不一致（realm / ct / 载体矩阵任一不满足） */
  clientMismatch: boolean
}

/**
 * 刷新一致性决策输入（RT 行是权威）。请求声明只在与 RT 行不一致且未
 * shareToken 时参与；`rowRealm` 是行上已存的签发快照，用于载体矩阵校验
 * （不再由 client_type 推导）。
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
  | 'native_pre_auth_app_fallback'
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
  source: 'endpoint-free' | 'postman' | 'client-policy' | 'native-pre-auth'
}

/** MFA 义务决策：visitor 豁免只看 effective 集合（且 `requireMfa=false`） */
export interface IWalnutAdminAuthMfaDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireMfa: boolean
  /** 未绑定 MFA 的用户是否被拦（realm 默认 + 策略字段；guard 不再写 realm 特判） */
  requireMfaSetup: boolean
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
  /**
   * post-auth 时来自 AT claim / AuthContext（服务端权威，含账号 realm）；
   * pre-auth 为 null —— 匿名入口尚无账号域，只能按声明端的 legacy 解释处理。
   */
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'realm' | 'clientType'> | null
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
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'realm' | 'clientType'> | null
  declaration: IWalnutAdminAuthDeclarationFacts | null
  endpoint: Pick<IWalnutAdminAuthEndpointFacts, 'signFree' | 'nativePreAuth'>
  isPostman: boolean
}

/** MFA 决策输入（`effectiveRoleNames=null` 表示 memo 失败，fail-closed 不豁免） */
export interface IWalnutAdminAuthMfaPolicyInput {
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'realm' | 'clientType'> | null
  /** memo 的 effective 角色集合；null = 失败，禁止回退 AT 快照 */
  effectiveRoleNames: readonly string[] | null
  endpoint: Pick<IWalnutAdminAuthEndpointFacts, 'mfaFree'>
}

/** Device 决策输入 */
export interface IWalnutAdminAuthDevicePolicyInput {
  stage: 'pre-auth' | 'post-auth'
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'realm' | 'clientType'> | null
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

  /**
   * 登录身份解析点（同步静态矩阵）：载体允许该账号域 **且** 登录通道服务该账号域，
   * 否则 40137。两个矩阵都与 clientType 推导无关；日志只打 userId / realm /
   * clientType / channel。保留给纯静态判定 / golden 矩阵；正式登录链应消费
   * `assertLoginEntryAllowed` 以同时执行策略行 `status` 与 `allowed_login_channels`。
   */
  assertLoginEntryRealm(input: {
    userRealm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    channel: IWalnutAdminLoginChannel
    userId?: string
  }): void {
    const decision = resolveLoginEntry({
      realm: input.userRealm,
      clientType: input.clientType,
      channel: input.channel,
    })

    if (decision.allow) {
      return
    }

    const gate = decision.gate === 'carrier' ? 'carrier' : 'channel'
    const error = new WalnutAdminRealmNotAllowedError(gate, input.userRealm, {
      clientType: input.clientType,
      channel: input.channel,
    })

    this.logger.warn(
      `[AuthIdentityRealm] login denied: userId=${input.userId ?? 'unknown'}, ` +
        `userRealm=${input.userRealm}, clientType=${input.clientType}, ` +
        `channel=${input.channel}, gate=${error.gate}, reason=${decision.reason}`,
    )

    throw new WalnutAdminExceptionIdentityRealmConflict()
  }

  /** 登录身份解析点（静态矩阵 + 策略行）：静态不允许 → 40137；策略停用 / 通道白名单
   * 排除 / 读取失败 → 40122 fail-closed（白名单只能收窄静态默认）。 */
  async assertLoginEntryAllowed(input: {
    userRealm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    channel: IWalnutAdminLoginChannel
    userId?: string
  }): Promise<void> {
    const policy = await this.readLoginEntryPolicy(input.userRealm, input.clientType)
    const decision = resolveLoginEntry({
      realm: input.userRealm,
      clientType: input.clientType,
      channel: input.channel,
      policy,
    })

    if (decision.allow) {
      return
    }

    if (decision.gate === 'policy') {
      this.logger.warn(
        `[AuthIdentityRealm] login denied by client policy: userId=${input.userId ?? 'unknown'}, ` +
          `userRealm=${input.userRealm}, clientType=${input.clientType}, ` +
          `channel=${input.channel}, reason=${decision.reason}`,
      )
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    const gate = decision.gate === 'carrier' ? 'carrier' : 'channel'
    const error = new WalnutAdminRealmNotAllowedError(gate, input.userRealm, {
      clientType: input.clientType,
      channel: input.channel,
    })

    this.logger.warn(
      `[AuthIdentityRealm] login denied: userId=${input.userId ?? 'unknown'}, ` +
        `userRealm=${input.userRealm}, clientType=${input.clientType}, ` +
        `channel=${input.channel}, gate=${error.gate}, reason=${decision.reason}`,
    )

    throw new WalnutAdminExceptionIdentityRealmConflict()
  }

  /**
   * 读取登录入口策略快照；策略服务未装配 / 抛错 / readFailed 统一折算为
   * `{ policy: null, readFailed: true }`，由 resolver 返回 40122 fail-closed。
   */
  private async readLoginEntryPolicy(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAuthResolverPolicyInput> {
    const meta = await this.readPolicyMeta(realm, clientType)

    if (meta === null || meta.meta.readFailed === true) {
      return { policy: null, readFailed: true }
    }

    return {
      policy: toPolicySnapshot(meta.meta.policy),
      readFailed: false,
    }
  }

  /**
   * 会话签发纵深的载体断言（`generateAuthTokens`）：realm 只来自 payload/user，
   * 载体不允许该域 → 40121（与 K6 前的 `assertLoginIdentity` 同码、同语义）。
   * 登录入口的主判定仍是 `assertLoginEntryRealm`（40137）。
   */
  assertCarrierRealm(input: {
    userRealm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    userId?: string
  }): void {
    try {
      assertCarrierAllowsRealm(input.userRealm, input.clientType)
    } catch (error) {
      if (!(error instanceof WalnutAdminRealmNotAllowedError)) {
        throw error
      }

      this.logger.warn(
        `Login denied by carrier realm: userId=${input.userId ?? 'unknown'}, ` +
          `userRealm=${input.userRealm}, clientType=${input.clientType}`,
      )
      throw new WalnutAdminExceptionClientMismatch()
    }
  }

  /**
   * AT × 会话身份一致性（JWT / WS 共用）。K7a：realm / ct 相等 **且** 两边的
   * `(realm, clientType)` 都被载体画像允许（shareToken 只放宽同 realm 的 ct）。
   * 载体矩阵是正向白名单，不是 clientType 推导 realm。
   */
  evaluateIdentityConsistency(
    input: IWalnutAdminAuthIdentityConsistencyInput,
  ): IWalnutAdminAuthIdentityConsistencyDecision {
    const tokenCarrierAllowed = this.carrierAllows(input.tokenRealm, input.tokenClientType)
    const sessionCarrierAllowed = this.carrierAllows(input.sessionRealm, input.sessionClientType)

    const clientMismatch =
      input.tokenRealm !== input.sessionRealm ||
      (input.tokenClientType !== input.sessionClientType && !input.shareAllowed) ||
      !tokenCarrierAllowed ||
      !sessionCarrierAllowed

    return {
      consistent: !clientMismatch,
      clientMismatch,
    }
  }

  /**
   * 刷新一致性（RT 行权威）：请求声明只在与行不一致且未 shareToken 时参与。
   * K7a：额外校验行 `(rowRealm, rowClientType)` 被载体画像允许 —— 不再由
   * client_type 推导 realm，但「该载体能否承载该域」仍是硬条件。
   * 40121 owner 仍是刷新 policy；40102/40123/40124 留在刷新服务。
   */
  evaluateRefresh(
    input: IWalnutAdminAuthRefreshPolicyInput,
  ): IWalnutAdminAuthRefreshPolicyDecision {
    const requestMismatch =
      input.requestClientType !== undefined &&
      input.requestClientType !== input.rowClientType &&
      !input.shareAllowed
    const carrierMismatch = !this.carrierAllows(input.rowRealm, input.rowClientType)
    const clientMismatch = requestMismatch || carrierMismatch

    if (clientMismatch) {
      return { allow: false, code: 40121, clientMismatch }
    }

    return { allow: true, clientMismatch }
  }

  /**
   * 匿名入口准入：声明合法 → 端允许集 → 载体允许域 ∩ 端点 realms → 端策略；
   * 未声明按 admin-web。非 @AuthFlow 的 Public 不判定（not_auth_flow）。
   * 端策略读取失败（`readFailed=true` / 解析器未装配）按 fail-closed 拒绝
   * （`policy_read_failed`），不能把「读不到策略」当成默认启用。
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

    // 入口 realm 准入 = 载体静态上限 ∩ 端点 @RequireRealm（realm 来自账号，不由载体推导）。
    const carrierRealms = isWalnutAdminClientType(declaredClientType)
      ? CARRIER_REALM_CEILING[declaredClientType]
      : []
    const eligibleRealms =
      metadata.realms.length === 0
        ? [...carrierRealms]
        : carrierRealms.filter((realm) => metadata.realms.includes(realm))

    if (eligibleRealms.length === 0) {
      return deny(40122, 'realm_not_allowed')
    }

    if (eligibleRealms.length === 1) {
      // 单 realm：保持原语义；调用方显式 policyStatus 覆盖只在这里生效。
      return this.decideEntryRealm(eligibleRealms[0]!, declaredClientType, input.policyStatus)
    }

    // 多 realm：任一 eligible 行读取成功且启用即允许进入登录链（账号可用性由登录后
    // access policy 判定）；全部停用 → policy_disabled，有读失败且无可用行 →
    // policy_read_failed（fail-closed）。
    const resolutions = await Promise.all(
      eligibleRealms.map(async (realm) => this.resolveEntryPolicyStatus(realm, declaredClientType)),
    )

    if (resolutions.some((resolution) => !resolution.readFailed && resolution.status === true)) {
      return allow('allowed')
    }

    return deny(
      40122,
      resolutions.some((resolution) => resolution.readFailed)
        ? 'policy_read_failed'
        : 'policy_disabled',
    )
  }

  /**
   * 单 realm 入口策略闸（如 OTP admin 自动注册前的端策略检查）：载体必须能承载该域，
   * 且该域端策略启用。复用 `evaluateEntry` 同一套 `(realm, clientType)` 解析与
   * readFailed fail-closed 口径 —— 调用方无需伪造端点元数据。
   */
  async evaluateRealmEntry(input: {
    realm: IWalnutAdminRealm
    clientType: IWalnutAdminClientType
    policyStatus?: boolean | null
  }): Promise<IWalnutAdminAuthPolicyDecision> {
    const pre = resolveEntryRealmPolicyDecision({
      realm: input.realm,
      clientType: input.clientType,
      policyStatus: input.policyStatus,
    })

    if (!pre.allow) {
      return deny(
        40122,
        pre.reason === 'realm_not_allowed' ? 'realm_not_allowed' : 'policy_disabled',
      )
    }

    return this.decideEntryRealm(input.realm, input.clientType, input.policyStatus)
  }

  /**
   * 注册策略决策：共享 OTP 登录入口只注册 app 账号；adminSignup 不再创建 admin。
   * 读取 `(targetRealm=app, clientType)` 策略行，读取失败按 40122 fail-closed。
   */
  async evaluateRegistration(input: {
    clientType: IWalnutAdminClientType
    newUserSignup: boolean
    adminSignup?: boolean
    channel?: IWalnutAdminLoginChannel
  }): Promise<IWalnutAdminAuthRegistrationDecision> {
    const channel = input.channel ?? LoginChannel.OTP
    const staticDecision = resolveRegistration({
      channel,
      clientType: input.clientType,
      newUserSignup: input.newUserSignup,
      adminSignup: input.adminSignup,
    })

    if (!staticDecision.allow || staticDecision.targetRealm === null) {
      return staticDecision
    }

    const meta = await this.readPolicyMeta(staticDecision.targetRealm, input.clientType)

    return resolveRegistration({
      channel,
      clientType: input.clientType,
      newUserSignup: input.newUserSignup,
      adminSignup: input.adminSignup,
      policy: {
        policy: meta === null ? null : toPolicySnapshot(meta.meta.policy),
        readFailed: meta === null || meta.meta.readFailed === true,
      },
    })
  }

  /** 单 realm 入口决策：显式 policyStatus（K1 覆盖）优先，否则按读取结果 fail-closed */
  private async decideEntryRealm(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    policyStatus?: boolean | null,
  ): Promise<IWalnutAdminAuthPolicyDecision> {
    if (policyStatus === false) {
      const decision = resolveEntryRealmPolicyDecision({
        realm,
        clientType,
        policyStatus,
      })
      return decision.allow ? allow('allowed') : deny(40122, 'policy_disabled')
    }

    if (policyStatus === true || policyStatus === null) {
      const decision = resolveEntryRealmPolicyDecision({
        realm,
        clientType,
        policyStatus,
      })
      return decision.allow ? allow('allowed') : deny(40122, 'realm_not_allowed')
    }

    const resolution = await this.resolveEntryPolicyStatus(realm, clientType)
    const decision = resolveEntryRealmPolicyDecision({
      realm,
      clientType,
      status: resolution.status,
      readFailed: resolution.readFailed,
    })

    if (decision.allow) {
      return allow('allowed')
    }

    return deny(
      40122,
      decision.reason === 'policy_read_failed' ? 'policy_read_failed' : 'policy_disabled',
    )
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
   * CAP 义务（pre-auth 按声明 / post-auth 按 AT ct）。
   * 追加 native 四条件 + 静态 override；其余（admin / 未声明 / 读失败）
   * 一律按 admin-web 最严档位。
   * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md §1.5.3
   */
  async evaluateCap(input: IWalnutAdminAuthCapPolicyInput): Promise<IWalnutAdminAuthCapDecision> {
    if (input.endpoint.capFree) {
      return this.capDecision(false, 'endpoint-free', 'endpoint_free')
    }

    if (input.isPostman) {
      return this.capDecision(false, 'postman', 'postman')
    }

    const declaredClientType = input.declaration?.clientType ?? null
    const declarationValid = input.declaration?.valid ?? true
    const declaredCapabilities =
      declaredClientType !== null && isWalnutAdminClientType(declaredClientType)
        ? getCarrierCapabilities(declaredClientType)
        : null
    const nativeDeclared =
      declaredClientType !== null &&
      declarationValid &&
      declaredCapabilities !== null &&
      declaredCapabilities.sign === 'session'
    const declaredRealm =
      declaredClientType === null ? null : getRealmByClientType(declaredClientType)

    // 2. 静态 override：端点 + 声明端 + 设备 + 策略四组条件（admin native 只有被
    //    显式列进 clientTypes 才可能通过）。同一端点可以有多条按 clientTypes 收窄的
    //    例外，按声明端选第一条匹配。
    const overrides = resolveWalnutAdminAuthAdmissionOverrides(
      input.endpoint.method,
      input.endpoint.path,
    )
    const override =
      declaredClientType === null
        ? undefined
        : overrides.find((entry) => entry.clientTypes.includes(declaredClientType))

    if (
      nativeDeclared &&
      declaredClientType !== null &&
      override !== undefined &&
      override.nativeCapExempt &&
      isWalnutAdminAuthAdmissionOverrideActive(override)
    ) {
      // admin native 例外必须读 **admin 档位**：app 行的 require_cap=false 不能
      // 作为 admin 用户免 CAP 的依据（K7b）。
      const policyRealm = override.adminNativeOnly ? Realm.ADMIN : (declaredRealm ?? Realm.ADMIN)
      const meta = await this.readPolicyMeta(policyRealm, declaredClientType)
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
          policyRequiresSign: meta.meta.policy.requireSign,
          policyRequiresMfa: meta.meta.policy.requireMfa,
          carrierAllowedRealms: isWalnutAdminClientType(declaredClientType)
            ? CARRIER_REALM_CEILING[declaredClientType]
            : [],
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

      // 窄回退：admin 行停用 / require_cap=true 时，app 账号仍按 **app 档位**完成
      // 原生 OTP / 刷新；admin 行读取失败 / sign 或 MFA floor 不满足 / app 行不可用
      // 一律不回退（CAP fail-closed）。回退不套用 admin 的 requiresSignAndMfa。
      if (
        !skipped &&
        meta !== null &&
        meta.meta.readFailed === false &&
        override.adminNativeOnly === true &&
        (!meta.meta.policy.status || meta.meta.policy.requireCap) &&
        meta.meta.policy.requireSign === true &&
        meta.meta.policy.requireMfa === true
      ) {
        const appMeta = await this.readPolicyMeta(Realm.APP, declaredClientType)

        if (
          appMeta !== null &&
          appMeta.meta.readFailed === false &&
          shouldSkipWalnutAdminAuthCapForOverride({
            entry: override,
            declaredClientType,
            declarationValid,
            declaredRealm: declaredRealm ?? Realm.ADMIN,
            deviceVerified: input.deviceVerified,
            policyStatus: appMeta.meta.policy.status,
            policyRequiresCap: appMeta.meta.policy.requireCap,
            policyRequiresSign: appMeta.meta.policy.requireSign,
            policyRequiresMfa: appMeta.meta.policy.requireMfa,
            carrierAllowedRealms: isWalnutAdminClientType(declaredClientType)
              ? CARRIER_REALM_CEILING[declaredClientType]
              : [],
            policyRealm: Realm.APP,
            policyReadFailed: appMeta.meta.readFailed,
          })
        ) {
          this.logger.debug(
            `[AuthAdmission] CAP override fell back to app policy ` +
              `(realm=${Realm.APP}, clientType=${declaredClientType})`,
          )

          return this.capDecision(
            false,
            'native-override',
            'native_pre_auth_app_fallback',
            policyVersionOf(appMeta.meta),
          )
        }
      }
    }

    // 2'. 已带 AT 的原生请求（非 Public）：pre-auth 读不到账号 realm，推迟到 post-auth。
    // CAP 认证后用 AT `(realm, ct)` 判定（admin 仍 admin 档、app 仍 app 档，不是免 CAP）。
    // LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
    if (
      input.stage === 'pre-auth' &&
      input.hasAccessToken === true &&
      input.endpoint.isPublic === false &&
      nativeDeclared &&
      declaredClientType !== null &&
      isWalnutAdminClientType(declaredClientType) &&
      CARRIER_REALM_CEILING[declaredClientType].includes(Realm.ADMIN) &&
      input.deviceVerified
    ) {
      return this.capDecision(false, 'native-pre-auth-defer', 'native_pre_auth_defer')
    }

    // 3'. post-auth：AT 的 `(realm, ct)` 都是服务端签发值，按账号域 + 载体读策略。
    if (input.stage === 'post-auth' && input.subject !== null) {
      const meta = await this.readPolicyMeta(input.subject.realm, input.subject.clientType)
      const obligation = resolveObligationDecision({
        realm: input.subject.realm,
        clientType: input.subject.clientType,
        occurrence: 'cap',
        policy: this.toResolverPolicy(meta),
      })

      if (obligation.source === 'policy-failure') {
        return this.capDecision(
          obligation.required,
          'policy-failure',
          'policy_read_failed',
          meta === null ? undefined : policyVersionOf(meta.meta),
        )
      }

      if (obligation.policyDisabled) {
        return this.capDecision(
          true,
          'client-policy',
          'client_policy_disabled',
          meta === null ? undefined : policyVersionOf(meta.meta),
        )
      }

      return this.capDecision(
        obligation.required,
        'client-policy',
        obligation.required ? 'client_policy' : 'client_policy',
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    // 3. native 预认证四条件。声明端能承载 admin 时先看 admin native 例外；
    // 仅 miniapp 保留该例外（ADR 0044：mobile-app 已接入标准 cap.js）。只按「条目
    // 存在」判定：过期 override 仍阻止 app-native 分支（否则 admin 会静默降档到 app 免 CAP）。
    const hasAdminNativeException =
      declaredClientType !== null &&
      isWalnutAdminClientType(declaredClientType) &&
      CARRIER_REALM_CEILING[declaredClientType].includes(Realm.ADMIN) &&
      overrides.some(
        (entry) => entry.adminNativeOnly === true && entry.clientTypes.includes(declaredClientType),
      )

    if (
      !hasAdminNativeException &&
      nativeDeclared &&
      declaredClientType !== null &&
      declaredRealm === Realm.APP
    ) {
      if (!input.deviceVerified) {
        return this.capDecision(true, 'admin-tier', 'device_unverified')
      }

      const meta = await this.readPolicyMeta(Realm.APP, declaredClientType)

      if (meta !== null && meta.meta.readFailed === false) {
        const obligation = resolveObligationDecision({
          realm: Realm.APP,
          clientType: declaredClientType,
          occurrence: 'cap',
          policy: this.toResolverPolicy(meta),
        })

        if (!obligation.policyDisabled && !obligation.required) {
          return this.capDecision(
            false,
            'native-pre-auth',
            'native_pre_auth',
            policyVersionOf(meta.meta),
          )
        }

        return this.capDecision(
          true,
          obligation.policyDisabled ? 'admin-tier' : 'client-policy',
          obligation.policyDisabled ? 'client_policy_disabled' : 'client_policy',
          policyVersionOf(meta.meta),
        )
      }

      return this.capDecision(true, 'policy-failure', 'policy_read_failed')
    }

    // 4. 其余声明：浏览器声明（admin-web / admin-desktop）按自身 `(admin, clientType)`
    // 档位判定（admin-desktop 不再被 admin-web 行覆盖）；未声明 / 无法确认的声明
    // 以及仍落入兜底的 native 声明保持 admin-web 最严档位（原生端不得靠 realm floor 降档）。
    const fallbackClientType =
      declarationValid &&
      declaredClientType !== null &&
      isWalnutAdminClientType(declaredClientType) &&
      isBrowserCapability(declaredClientType)
        ? declaredClientType
        : DefaultClientType
    const adminTier = await this.readPolicyMeta(Realm.ADMIN, fallbackClientType)

    if (adminTier !== null && adminTier.meta.readFailed === false) {
      const obligation = resolveObligationDecision({
        realm: Realm.ADMIN,
        clientType: fallbackClientType,
        occurrence: 'cap',
        policy: this.toResolverPolicy(adminTier),
      })

      if (!obligation.policyDisabled && !obligation.required) {
        // 运维显式把该浏览器端的 require_cap 关掉时，admin 档位本身就不要求 CAP。
        return this.capDecision(false, 'admin-tier', 'admin_tier', policyVersionOf(adminTier.meta))
      }

      return this.capDecision(
        true,
        'admin-tier',
        obligation.policyDisabled ? 'client_policy_disabled' : 'admin_tier',
        policyVersionOf(adminTier.meta),
      )
    }

    return this.capDecision(true, 'policy-failure', 'policy_read_failed')
  }

  /**
   * Sign 义务：`@SignFree` / Postman 跳过；`@NativePreAuth` 的 native 登录入口
   * pre-auth 免签，登录后 native 仍要 `mode=session`（signKey）。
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

    // native 登录入口按 @NativePreAuth 免签（只对有 per-session 签名通道的声明端）。
    if (
      input.stage === 'pre-auth' &&
      input.endpoint.nativePreAuth &&
      input.declaration !== null &&
      input.declaration.valid &&
      input.declaration.clientType !== null &&
      resolveSignChannelMode(input.declaration.clientType) === 'session'
    ) {
      return this.signDecision(false, 'native-pre-auth', 'native_pre_auth')
    }

    const subject = input.stage === 'post-auth' ? input.subject : null
    const clientType = subject?.clientType ?? DefaultClientType
    const realm = subject?.realm ?? Realm.ADMIN
    const meta = await this.readPolicyMeta(realm, clientType)
    const signMode = resolveSignChannelMode(clientType)
    const obligation = resolveObligationDecision({
      realm,
      clientType,
      occurrence: 'sign',
      policy: this.toResolverPolicy(meta),
    })

    if (obligation.source === 'policy-failure' || obligation.required) {
      return this.signDecision(
        obligation.required,
        'client-policy',
        obligation.source === 'policy-failure' ? 'policy_read_failed' : 'allowed',
        signMode,
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    return this.signDecision(
      false,
      'client-policy',
      'client_policy',
      signMode,
      meta === null ? undefined : policyVersionOf(meta.meta),
    )
  }

  /**
   * MFA 义务：visitor 豁免只看 effective 集合恰为 visitor（null = memo 失败，不豁免）。
   * admin realm 在策略不可用（readFailed / meta=null / status=false）时 fail-closed：
   * 一律要求 MFA 且不允许 visitor 豁免；app realm 无 MFA 通道，保持既有基线。
   * LINK: auth-kernel-refactor-plan §1.5.3
   */
  async evaluateMfa(input: IWalnutAdminAuthMfaPolicyInput): Promise<IWalnutAdminAuthMfaDecision> {
    if (input.endpoint.mfaFree) {
      return this.mfaDecision(false, false, false, 'endpoint_free')
    }

    if (input.subject === null) {
      return this.mfaDecision(false, false, false, 'anonymous')
    }

    const { realm, clientType } = input.subject
    const meta = await this.readPolicyMeta(realm, clientType)
    const decision = resolveMfaDecision({
      realm,
      clientType,
      effectiveRoleNames: input.effectiveRoleNames,
      policy: this.toResolverPolicy(meta),
    })

    return this.mfaDecision(
      decision.requireMfa,
      decision.requireMfaSetup,
      decision.visitorExempt,
      decision.visitorExempt ? 'visitor_exempt' : 'allowed',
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

    const subject = input.stage === 'post-auth' ? input.subject : null
    const clientType = subject?.clientType ?? DefaultClientType
    const realm = subject?.realm ?? Realm.ADMIN
    const meta = await this.readPolicyMeta(realm, clientType)
    const obligation = resolveObligationDecision({
      realm,
      clientType,
      occurrence: 'device',
      policy: this.toResolverPolicy(meta),
    })

    if (obligation.source === 'policy-failure') {
      return this.deviceDecision(true, 'policy_read_failed')
    }

    if (obligation.policyDisabled) {
      return this.deviceDecision(
        true,
        'client_policy_disabled',
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    return this.deviceDecision(
      obligation.required,
      'client_policy',
      meta === null ? undefined : policyVersionOf(meta.meta),
    )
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
    requireMfaSetup: boolean,
    visitorExempt: boolean,
    reason: WalnutAdminAuthObligationReason,
    policyVersion = 'n/a',
  ): IWalnutAdminAuthMfaDecision {
    return {
      ...obligationBase(reason, requireMfa ? [{ type: 'mfa' }] : [], policyVersion),
      requireMfa,
      requireMfaSetup,
      visitorExempt,
    }
  }

  /** 载体静态上限校验（未知输入默认拒绝） */
  private carrierAllows(realm: IWalnutAdminRealm, clientType: IWalnutAdminClientType): boolean {
    return (
      isWalnutAdminRealm(realm) &&
      isWalnutAdminClientType(clientType) &&
      CARRIER_REALM_CEILING[clientType].includes(realm)
    )
  }

  /** 策略 meta → 纯解析器输入（未装配 / 抛错记为 readFailed） */
  private toResolverPolicy(
    meta: { meta: IWalnutAdminClientPolicyMeta } | null,
  ): IWalnutAdminAuthResolverPolicyInput | null {
    if (meta === null) {
      return null
    }

    return {
      policy: toPolicySnapshot(meta.meta.policy),
      readFailed: meta.meta.readFailed,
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

  /** 读 `(realm, clientType)` 策略元数据；未装配 / 抛错 → null（调用方按 fail-closed 处理） */
  private async readPolicyMeta(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<{ meta: IWalnutAdminClientPolicyMeta } | null> {
    if (this.clientPolicyService === undefined) {
      return null
    }

    try {
      return { meta: await this.clientPolicyService.resolveWithMeta(realm, clientType) }
    } catch (error) {
      this.logger.warn(
        `[AuthAdmission] client policy meta read failed for ${realm}:${clientType}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
      return null
    }
  }

  /**
   * 入口端策略 status + 读取失败信号（三态语义）：用 `resolveWithMeta` 保留
   * `readFailed`；未装配解析器 / 抛错同样按 `readFailed=true` 返回，由入口决策
   * fail-closed 拒绝（不能把读失败当成默认启用）。
   */
  private async resolveEntryPolicyStatus(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<{ status: boolean; readFailed: boolean }> {
    if (this.clientPolicyService === undefined) {
      this.logger.warn(
        `[AuthAdmission] client policy resolver unavailable for ${realm}:${clientType}; denying entry (fail-closed)`,
      )
      return { status: false, readFailed: true }
    }

    try {
      const meta = await this.clientPolicyService.resolveWithMeta(realm, clientType)
      return { status: meta.policy.status, readFailed: meta.readFailed }
    } catch (error) {
      this.logger.warn(
        `[AuthAdmission] client policy read failed for ${realm}:${clientType}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return { status: false, readFailed: true }
    }
  }
}
