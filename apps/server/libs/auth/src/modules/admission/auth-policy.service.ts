import type { IWalnutAdminConstAppAuthAdmissionMode } from '@walnut-server/const/app/auth'
import type {
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
} from '@walnut/contract'
import type { IWalnutAdminClientPolicyMeta } from '../client/client-policy.service'
import type {
  IWalnutAdminAuthRegistrationDecision,
  IWalnutAdminAuthResolverPolicyInput,
} from './auth-policy.resolver'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { isWalnutAdminAuthAdmissionMode } from '@walnut-server/const/app/auth'
import { WalnutAdminExceptionClientNotAllowed } from '@walnut-server/exceptions/business/auth'
import {
  DefaultClientType,
  isBrowserCapability,
  isNativeCapability,
  isWalnutAdminClientType,
  LoginChannel,
} from '@walnut/contract'
import { AuthClientPolicyService } from '../client/client-policy.service'
import {
  resolveLoginEntry,
  resolveMfaDecision,
  resolveObligationDecision,
  resolveRegistration,
  toPolicySnapshot,
} from './auth-policy.resolver'

/**
 * 准入决策阶段（与 IWalnutAdminAuthDecisionStage 对齐）。
 *
 * K2 落 entry / access 两个最小决策；K3 追加 obligation（CAP / Sign / MFA /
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
  | 'policy_disabled'
  | 'policy_read_failed'
  | 'subject_missing'
  | 'allowed'

/** 端点准入元数据（K2 由装饰器写入；未声明的 handler 为 null） */
export interface IWalnutAdminAuthAdmissionMetadata {
  clientTypes: readonly IWalnutAdminClientType[]
  authenticatedOnly: boolean
  /** `@AuthFlow` 标记；只有消费声明的匿名入口才参与 entry 判定 */
  authFlow: 'login' | 'refresh' | null
  /** `@Public` 声明的端点：default-deny 下缺 client 不按「缺元数据」拒绝 */
  isPublic?: boolean
  /** `@RequireAccess()` 声明的端点：需要原子化的准入元数据标记 */
  access?: boolean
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
   * 端策略 status；undefined = 由本 service 解析。
   * null = 显式「尚未解析」（K1 调用方），不据此拒绝。
   */
  policyStatus?: boolean | null
}

/** 已认证访问的 policy 输入（subject 只按 clientType 与端点约束比对） */
export interface IWalnutAdminAuthAccessPolicyInput {
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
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
  tokenClientType: IWalnutAdminClientType
  sessionClientType: IWalnutAdminClientType
  /** `shareToken` 只放宽 clientType 不一致 */
  shareAllowed: boolean
}

/**
 * 身份一致性决策（K7a）：AT × 会话的 clientType 相等（shareToken 可放宽）。
 * 账号是全局的，不再有账号类别维度。
 */
export interface IWalnutAdminAuthIdentityConsistencyDecision {
  consistent: boolean
  /** AT × 会话不一致（clientType 不同且未允许 shareToken） */
  clientMismatch: boolean
}

/**
 * 刷新一致性决策输入（RT 行是权威）。请求声明只在与 RT 行不一致且未
 * shareToken 时参与。
 */
export interface IWalnutAdminAuthRefreshPolicyInput {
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
  /** `@CapFree`：`true` 全端豁免；`'native'` 只豁免服务端核实的原生会话（浏览器仍走 CAP） */
  capFree: boolean | 'native'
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
    | 'admin-tier'
    | 'policy-failure'
}

/**
 * Sign 义务决策。四端统一 browser-style 请求签名（`mode='anonymous'` 是历史命名，不再是
 * 旧 native per-session signKey 通道；v1 / 旧头 / 旧通道已删除）。
 */
export interface IWalnutAdminAuthSignDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireSign: boolean
  mode: 'anonymous'
  source: 'endpoint-free' | 'postman' | 'client-policy' | 'native-pre-auth'
}

/** MFA 义务决策：端策略 requireMfa 或任意角色 require_mfa 即要求；不再有名字豁免 */
export interface IWalnutAdminAuthMfaDecision extends IWalnutAdminAuthObligationDecisionBase {
  requireMfa: boolean
  /** 未绑定 MFA 的用户是否被拦（端策略 + 角色要求；guard 不再写端特判） */
  requireMfaSetup: boolean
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
  /** post-auth 时来自 AT claim / AuthContext（服务端权威）；pre-auth 为 null */
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
  declaration: IWalnutAdminAuthDeclarationFacts | null
  /** DeviceGuard 写下的 `context.device.verified`；`@DeviceFree` 恒 false */
  deviceVerified: boolean
  /**
   * `@CapFree('native')` 专用：服务端核实的原生会话事实（Active RT 行 clientType 为
   * miniapp/mobile-app 且与请求设备匹配）。由 guard 解析，policy 本身不查库；
   * 未提供 / false 时绝不免 CAP（不信任 `x-client-type` 自报声明）。
   */
  verifiedNative?: boolean
  /**
   * 请求是否携带 `Authorization`（pre-auth 阶段无法验签，只作为「这是已登录请求」的
   * 信号）。**只用于把 CAP 义务推迟到 post-auth**。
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

/**
 * MFA 决策输入：`roleRequiresMfa` 由调用方从全量启用绑定角色计算
 * （任一 require_mfa=true）；`null` = 读取失败 → fail-closed。
 */
export interface IWalnutAdminAuthMfaPolicyInput {
  subject: Pick<IWalnutAdminAuthSubjectFacts, 'clientType'> | null
  roleRequiresMfa: boolean | null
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
 * pre-auth 义务（Sign / Device）的「按声明端读策略」目标（F-05）：已声明且合法 → 该端
 * 自身策略；未声明 / 非法声明 → 最严兜底 `admin-web`。声明只是客户端自报（不是身份）：
 * 启用端由 validation 强制 requireDevice+requireSign，停用端 resolver 恒要求、读失败
 * fail-closed，因此伪造声明不能降档。
 */
function resolvePreAuthPolicyTarget(declaration: IWalnutAdminAuthDeclarationFacts | null): {
  clientType: IWalnutAdminClientType
} {
  const declaredClientType = declaration?.clientType ?? null

  if (
    declaration?.valid !== true ||
    declaredClientType === null ||
    !isWalnutAdminClientType(declaredClientType)
  ) {
    return { clientType: DefaultClientType }
  }

  return { clientType: declaredClientType }
}

/**
 * 准入 PDP（Policy Decision Point）。
 * 只做 clientType / 声明合法性 / 端策略 status 决策，不验证 JWT / 会话 / av；
 * 不 import guards（依赖只能 guards → auth），AdmissionGuard 与刷新入口共用本 service。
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
   * - 未装配 ConfigService / 未配置 / 脏值 → `observe`；
   * - `entry` 才在 AdmissionGuard 里产生 enforce。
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
   * 登录身份解析点（同步静态矩阵）：载体必须支持该通道，否则 40122。
   * 登录通道差异：OTP / OPAQUE / QR 全端可用；OAuth 仅 Web / Desktop；WeChat 仅小程序。
   * 保留给纯静态判定；正式登录链应消费 `assertLoginEntryAllowed` 以同时执行策略行
   * `status` 与 `allowed_login_channels`。
   */
  assertLoginEntry(input: {
    clientType: IWalnutAdminClientType
    channel: IWalnutAdminLoginChannel
    userId?: string
  }): void {
    const decision = resolveLoginEntry({
      clientType: input.clientType,
      channel: input.channel,
    })

    if (decision.allow) {
      return
    }

    this.logger.warn(
      `[AuthIdentity] login denied: userId=${input.userId ?? 'unknown'}, ` +
        `clientType=${input.clientType}, channel=${input.channel}, ` +
        `gate=${decision.gate ?? 'channel'}, reason=${decision.reason}`,
    )

    throw new WalnutAdminExceptionClientNotAllowed()
  }

  /** 登录身份解析点（静态矩阵 + 策略行）：不允许 / 策略停用 / 通道白名单排除 /
   * 读取失败 → 40122 fail-closed（白名单只能收窄静态默认）。 */
  async assertLoginEntryAllowed(input: {
    clientType: IWalnutAdminClientType
    channel: IWalnutAdminLoginChannel
    userId?: string
  }): Promise<void> {
    const policy = await this.readLoginEntryPolicy(input.clientType)
    const decision = resolveLoginEntry({
      clientType: input.clientType,
      channel: input.channel,
      policy,
    })

    if (decision.allow) {
      return
    }

    this.logger.warn(
      `[AuthIdentity] login denied: userId=${input.userId ?? 'unknown'}, ` +
        `clientType=${input.clientType}, channel=${input.channel}, ` +
        `gate=${decision.gate ?? 'channel'}, reason=${decision.reason}`,
    )
    throw new WalnutAdminExceptionClientNotAllowed()
  }

  /**
   * 读取登录入口策略快照；策略服务未装配 / 抛错 / readFailed 统一折算为
   * `{ policy: null, readFailed: true }`，由 resolver 返回 40122 fail-closed。
   */
  private async readLoginEntryPolicy(
    clientType: IWalnutAdminClientType,
  ): Promise<IWalnutAdminAuthResolverPolicyInput> {
    const meta = await this.readPolicyMeta(clientType)

    if (meta === null || meta.meta.readFailed === true) {
      return { policy: null, readFailed: true }
    }

    return {
      policy: toPolicySnapshot(meta.meta.policy),
      readFailed: false,
    }
  }

  /**
   * AT × 会话身份一致性（JWT / WS 共用）。clientType 相等（shareToken 可放宽）。
   */
  evaluateIdentityConsistency(
    input: IWalnutAdminAuthIdentityConsistencyInput,
  ): IWalnutAdminAuthIdentityConsistencyDecision {
    const clientMismatch = input.tokenClientType !== input.sessionClientType && !input.shareAllowed

    return {
      consistent: !clientMismatch,
      clientMismatch,
    }
  }

  /**
   * 刷新一致性（RT 行权威）：请求声明只在与行不一致且未 shareToken 时参与。
   * 40121 owner 仍是刷新 policy；40102/40123/40124 留在刷新服务。
   */
  evaluateRefresh(
    input: IWalnutAdminAuthRefreshPolicyInput,
  ): IWalnutAdminAuthRefreshPolicyDecision {
    const clientMismatch =
      input.requestClientType !== undefined &&
      input.requestClientType !== input.rowClientType &&
      !input.shareAllowed

    if (clientMismatch) {
      return { allow: false, code: 40121, clientMismatch }
    }

    return { allow: true, clientMismatch }
  }

  /**
   * 匿名入口准入：声明合法 → 端允许集 → 端策略；未声明按 admin-web。
   * 非 @AuthFlow 的 Public 不做策略判定，但 `@RequireClientType` 仍按合法声明端收窄
   * （R1：RSA 握手端点只给 Web / Desktop）。端策略读失败按 fail-closed 拒绝（`policy_read_failed`）。
   */
  async evaluateEntry(
    input: IWalnutAdminAuthEntryPolicyInput,
  ): Promise<IWalnutAdminAuthPolicyDecision> {
    const { metadata } = input

    if (metadata === null) {
      // 未声明元数据：K2 只记录，不拒绝（K4 才接管全量）。
      return allow('metadata_missing')
    }

    const declaredClientType = input.declaration.clientType ?? DefaultClientType

    if (metadata.authFlow === null) {
      // 非 AuthFlow Public：不做策略判定，但 `@RequireClientType` 仍是约束
      // （否则 decorator 只对已认证请求生效，匿名握手端点的端白名单形同虚设）。
      if (
        metadata.clientTypes.length > 0 &&
        input.declaration.valid &&
        !metadata.clientTypes.includes(declaredClientType)
      ) {
        return deny(40122, 'client_not_allowed')
      }

      return allow('not_auth_flow')
    }

    // 40099 只对**消费声明的入口**产生：端点声明了 clientType 白名单，声明却非法。
    if (metadata.clientTypes.length > 0 && !input.declaration.valid) {
      return deny(40099, 'declaration_invalid')
    }

    if (metadata.clientTypes.length > 0 && !metadata.clientTypes.includes(declaredClientType)) {
      return deny(40122, 'client_not_allowed')
    }

    return this.decideEntryClient(declaredClientType, input.policyStatus)
  }

  /**
   * 注册策略决策：公共自助注册统一授予最低权限角色（`app-user`），管理端建号不走此路径。
   * 读取 `clientType` 策略行，读取失败按 40122 fail-closed。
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

    if (!staticDecision.allow || staticDecision.defaultRoleKey === null) {
      return staticDecision
    }

    const meta = await this.readPolicyMeta(input.clientType)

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

  /** 单 clientType 入口决策：显式 policyStatus（K1 覆盖）优先，否则按读取结果 fail-closed */
  private async decideEntryClient(
    clientType: IWalnutAdminClientType,
    policyStatus?: boolean | null,
  ): Promise<IWalnutAdminAuthPolicyDecision> {
    if (!isWalnutAdminClientType(clientType)) {
      return deny(40122, 'client_not_allowed')
    }

    if (policyStatus === false) {
      return deny(40122, 'policy_disabled')
    }

    if (policyStatus === true || policyStatus === null) {
      return allow('allowed')
    }

    const resolution = await this.resolveEntryPolicyStatus(clientType)

    if (resolution.readFailed) {
      return deny(40122, 'policy_read_failed')
    }

    if (!resolution.status) {
      return deny(40122, 'policy_disabled')
    }

    return allow('allowed')
  }

  /**
   * 已认证访问准入（K2 仍是 observe）：端点 clientType 允许集约束；
   * 40121 owner 仍是 JWT，本方法只产出决策、不抛错。
   */
  evaluateAccess(input: IWalnutAdminAuthAccessPolicyInput): IWalnutAdminAuthPolicyDecision {
    if (input.subject === null) {
      return deny(40101, 'subject_missing')
    }

    const { metadata } = input

    if (metadata === null) {
      // K4 `all`：缺元数据只记 metadata_missing 并放行；K5 `default-deny` 才 40122。
      return input.failClosedOnMissingMetadata === true
        ? deny(40122, 'metadata_missing')
        : allow('metadata_missing')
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
   * 原生端四端（含 miniapp 的 `cap-wx`）都具备标准 CAP 求解能力，不再有 CAP 等价例外；
   * 其余（未声明 / 读失败）一律按 admin-web 最严档位判定。
   */
  async evaluateCap(input: IWalnutAdminAuthCapPolicyInput): Promise<IWalnutAdminAuthCapDecision> {
    if (input.endpoint.capFree === true) {
      return this.capDecision(false, 'endpoint-free', 'endpoint_free')
    }

    if (input.isPostman) {
      return this.capDecision(false, 'postman', 'postman')
    }

    // `@CapFree('native')` 只按服务端核实的原生会话事实豁免（signout 无 cookie/CAP
    // 也能登出）；伪造 `x-client-type` 的浏览器 / 未声明一律按最严档位要求 CAP。
    if (input.endpoint.capFree === 'native') {
      if (input.verifiedNative === true) {
        return this.capDecision(false, 'endpoint-free', 'endpoint_free')
      }

      return this.capDecision(true, 'admin-tier', 'admin_tier')
    }

    const declaredClientType = input.declaration?.clientType ?? null
    const declarationValid = input.declaration?.valid ?? true
    // native 载体 = 无 cookie jar 的 miniapp / mobile-app（以 RT 通道判据）。
    const nativeDeclared =
      declaredClientType !== null && declarationValid && isNativeCapability(declaredClientType)

    // 2'. 已带 AT 的原生请求（非 Public）：pre-auth 读不到账号事实，推迟到 post-auth。
    // CAP 认证后用 AT 的 clientType 判定（不是免 CAP）。
    if (
      input.stage === 'pre-auth' &&
      input.hasAccessToken === true &&
      input.endpoint.isPublic === false &&
      nativeDeclared &&
      declaredClientType !== null &&
      isWalnutAdminClientType(declaredClientType) &&
      input.deviceVerified
    ) {
      return this.capDecision(false, 'native-pre-auth-defer', 'native_pre_auth_defer')
    }

    // 3'. post-auth：AT 的 ct 是服务端签发值，按该端读策略。
    if (input.stage === 'post-auth' && input.subject !== null) {
      const meta = await this.readPolicyMeta(input.subject.clientType)
      const obligation = resolveObligationDecision({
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
        'client_policy',
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    // 3. native 预认证：所有原生载体（miniapp / mobile-app）都要求设备已验证，
    // 并按自身声明档位读策略（默认 requireCap=true 走标准 CAP）。
    if (nativeDeclared && declaredClientType !== null) {
      if (!input.deviceVerified) {
        return this.capDecision(true, 'admin-tier', 'device_unverified')
      }

      const meta = await this.readPolicyMeta(declaredClientType)

      if (meta !== null && meta.meta.readFailed === false) {
        const obligation = resolveObligationDecision({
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

    // 4. 其余声明：浏览器声明（admin-web / admin-desktop）按自身档位判定；
    // 未声明 / 无法确认的声明以及仍落入兜底的 native 声明保持 admin-web 最严档位。
    const fallbackClientType =
      declarationValid &&
      declaredClientType !== null &&
      isWalnutAdminClientType(declaredClientType) &&
      isBrowserCapability(declaredClientType)
        ? declaredClientType
        : DefaultClientType
    const strictTier = await this.readPolicyMeta(fallbackClientType)

    if (strictTier !== null && strictTier.meta.readFailed === false) {
      const obligation = resolveObligationDecision({
        clientType: fallbackClientType,
        occurrence: 'cap',
        policy: this.toResolverPolicy(strictTier),
      })

      if (!obligation.policyDisabled && !obligation.required) {
        // 运维显式把该浏览器端的 require_cap 关掉时，本身就不要求 CAP。
        return this.capDecision(false, 'admin-tier', 'admin_tier', policyVersionOf(strictTier.meta))
      }

      return this.capDecision(
        true,
        'admin-tier',
        obligation.policyDisabled ? 'client_policy_disabled' : 'admin_tier',
        policyVersionOf(strictTier.meta),
      )
    }

    return this.capDecision(true, 'policy-failure', 'policy_read_failed')
  }

  /**
   * Sign 义务：@SignFree / Postman 跳过；@NativePreAuth 的 native 登录入口 pre-auth 免签
   * （登录前没有 aesKey/sessionKey；登录后统一 browser-style 双因子）。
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

    // native 登录入口按 @NativePreAuth 免签：判据是「原生载体」（无 cookie jar）。
    if (
      input.stage === 'pre-auth' &&
      input.endpoint.nativePreAuth &&
      input.declaration !== null &&
      input.declaration.valid &&
      input.declaration.clientType !== null &&
      isNativeCapability(input.declaration.clientType)
    ) {
      return this.signDecision(false, 'native-pre-auth', 'native_pre_auth')
    }

    // F-05：post-auth 以 AT 的 ct 为权威；pre-auth 按声明端读自身策略
    // （未声明 / 非法声明 → admin-web 最严兜底）。
    const preAuthTarget =
      input.stage === 'pre-auth' ? resolvePreAuthPolicyTarget(input.declaration) : null
    const subject = input.stage === 'post-auth' ? input.subject : null
    const clientType = subject?.clientType ?? preAuthTarget?.clientType ?? DefaultClientType
    const meta = await this.readPolicyMeta(clientType)
    const obligation = resolveObligationDecision({
      clientType,
      occurrence: 'sign',
      policy: this.toResolverPolicy(meta),
    })

    if (obligation.source === 'policy-failure' || obligation.required) {
      return this.signDecision(
        obligation.required,
        'client-policy',
        obligation.source === 'policy-failure' ? 'policy_read_failed' : 'allowed',
        meta === null ? undefined : policyVersionOf(meta.meta),
      )
    }

    return this.signDecision(
      false,
      'client-policy',
      'client_policy',
      meta === null ? undefined : policyVersionOf(meta.meta),
    )
  }

  /**
   * MFA 义务：端策略 requireMfa=true 或任意有效绑定角色 require_mfa=true → 要求 MFA；
   * `roleRequiresMfa=null`（角色读取失败）/ 策略不可用 / 停用一律 fail-closed 要求 MFA+setup。
   */
  async evaluateMfa(input: IWalnutAdminAuthMfaPolicyInput): Promise<IWalnutAdminAuthMfaDecision> {
    if (input.endpoint.mfaFree) {
      return this.mfaDecision(false, false, 'endpoint_free')
    }

    if (input.subject === null) {
      return this.mfaDecision(false, false, 'anonymous')
    }

    const meta = await this.readPolicyMeta(input.subject.clientType)
    const decision = resolveMfaDecision({
      clientType: input.subject.clientType,
      roleRequiresMfa: input.roleRequiresMfa,
      policy: this.toResolverPolicy(meta),
    })

    return this.mfaDecision(
      decision.requireMfa,
      decision.requireMfaSetup,
      decision.policyUnavailable || decision.policyDisabled ? 'policy_read_failed' : 'allowed',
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

    // F-05：pre-auth 按声明端读自身策略（未声明 / 非法声明 → admin-web 最严兜底）；
    // post-auth 仍以 AT 的 ct 为准。
    const preAuthTarget =
      input.stage === 'pre-auth' ? resolvePreAuthPolicyTarget(input.declaration) : null
    const subject = input.stage === 'post-auth' ? input.subject : null
    const clientType = subject?.clientType ?? preAuthTarget?.clientType ?? DefaultClientType
    const meta = await this.readPolicyMeta(clientType)
    const obligation = resolveObligationDecision({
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
    policyVersion = 'n/a',
  ): IWalnutAdminAuthSignDecision {
    const mode = 'anonymous' as const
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
    reason: WalnutAdminAuthObligationReason,
    policyVersion = 'n/a',
  ): IWalnutAdminAuthMfaDecision {
    return {
      ...obligationBase(reason, requireMfa ? [{ type: 'mfa' }] : [], policyVersion),
      requireMfa,
      requireMfaSetup,
    }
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

  /** 读 clientType 策略元数据；未装配 / 抛错 → null（调用方按 fail-closed 处理） */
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
        `[AuthAdmission] client policy meta read failed for ${clientType}: ` +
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
    clientType: IWalnutAdminClientType,
  ): Promise<{ status: boolean; readFailed: boolean }> {
    if (this.clientPolicyService === undefined) {
      this.logger.warn(
        `[AuthAdmission] client policy resolver unavailable for ${clientType}; denying entry (fail-closed)`,
      )
      return { status: false, readFailed: true }
    }

    try {
      const meta = await this.clientPolicyService.resolveWithMeta(clientType)
      return { status: meta.policy.status, readFailed: meta.readFailed }
    } catch (error) {
      this.logger.warn(
        `[AuthAdmission] client policy read failed for ${clientType}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return { status: false, readFailed: true }
    }
  }
}
