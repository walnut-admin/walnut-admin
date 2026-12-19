import type {
  IWalnutAdminAuthAdmissionMetadata,
  IWalnutAdminAuthPolicyDecision,
} from '@walnut-server/auth'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { CanActivate, ExecutionContext, Injectable, Logger, Optional } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { AuthMetricsService } from '@walnut-server/observability'

/**
 * 准入守卫（JWT 之后 / post-auth Risk/CAP 之前），只做 realm / clientType 准入。
 * - 非法声明（`valid=false` 且有原始串）是 malformed request：无论 admission mode /
 *   是否已登录一律先 40099（K4 删除 controller 预解析后本 guard 是唯一 owner）。
 * - 匿名 `@AuthFlow('login')` 入口：K2 起由本 guard 执行 40122（observe 不回滚既有校验）。
 * - 已认证访问：`all`（及 K5 的 `default-deny`）执行 `evaluateAccess`；40121 身份一致性
 *   在 JWT 层始终 enforce（K6 删除旧 kill switch），40122 由端点 metadata 产生。只读 `req.auth`。
 * - `all` 缺元数据只记 `metadata_missing` 放行；`default-deny` 才 40122（K5）。
 */
@Injectable()
export class WalnutAdminGuardRealm implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardRealm.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly authPolicyService: AuthPolicyService,
    // 指标是全局观测面；纯单测可以不装（不因缺指标改变任何判定）
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // WS / RPC 不在观察面（AuthContext 由 HTTP middleware 创建）
    if (context.getType() !== 'http') {
      return true
    }

    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const auth = request.auth

    if (auth === undefined || auth === null) {
      this.recordDecision('access', 'context_missing', {
        allow: false,
        code: 40101,
      })
      this.authMetrics?.recordContextMissing({ stage: 'access' })
      return true
    }

    const stage = auth.subject === null ? 'entry' : 'access'

    // malformed request 先于任何准入判定：非法 `clientType` 不允许被静默回落成
    // admin-web（K4 删除 controller 预解析后的唯一 owner）。这里不看 admission mode，
    // 也不看是否已登录 —— 已认证请求同样在消费 RT/ticket 之前失败。
    if (auth.declaration.valid === false && auth.declaration.raw !== null) {
      const decision = { allow: false, code: 40099 as const }
      this.recordDecision(stage, 'declaration_invalid', decision, auth.requestId, 'deny')
      throw this.toException(decision.code)
    }

    const metadata = this.readMetadata(context)
    const mode = this.authPolicyService.getAdmissionMode()
    const isAnonymous = auth.subject === null

    const decision = isAnonymous
      ? await this.authPolicyService.evaluateEntry({
          declaration: auth.declaration,
          metadata,
        })
      : this.authPolicyService.evaluateAccess({
          subject: auth.subject,
          realmFacts: auth.realmFacts,
          metadata,
          failClosedOnMissingMetadata: mode === 'default-deny',
        })

    // 入口白名单是 K2 前的既有行为，K4 删除 controller 断言后由本 guard 唯一执行
    // （observe 不回滚 40099 / 40122）。refresh 的消费者是 AuthRefreshEntryGuard / policy。
    const enforceEntry = isAnonymous && metadata?.authFlow === 'login'
    const enforceAccess = !isAnonymous && (mode === 'all' || mode === 'default-deny')
    // R1：非 @AuthFlow 的匿名 Public 端点若声明了 @RequireClientType（如 RSA 握手 /
    // 公钥端点限定 Web / Desktop），仍按合法声明端 enforce；不做 realm / 端策略判定。
    const enforceNonFlowClientType =
      isAnonymous &&
      metadata !== null &&
      metadata.isPublic &&
      metadata.authFlow === null &&
      metadata.clientTypes.length > 0

    if (!decision.allow && (enforceEntry || enforceAccess || enforceNonFlowClientType)) {
      // 40101 仍归 JWT 内核（缺会话 / 缺 sid）；RealmGuard 不接管，只记录观察。
      if (enforceAccess && decision.code === 40101) {
        this.recordDecision(stage, decision.reason, decision, auth.requestId)
        return true
      }

      this.recordDecision(stage, decision.reason, decision, auth.requestId, 'deny')
      throw this.toException(decision.code)
    }

    this.recordDecision(stage, decision.reason, decision, auth.requestId)

    if (!isAnonymous && auth.realmFacts === null) {
      this.authMetrics?.recordContextMissing({ stage: 'access' })
    }

    return true
  }

  /**
   * 读端点准入元数据（只读 metadata key，不 import decorators —— 边界见
   * `auth-policy-boundary.drift.spec.ts`）。
   */
  private readMetadata(context: ExecutionContext): IWalnutAdminAuthAdmissionMetadata | null {
    const targets = [context.getHandler(), context.getClass()]
    const realms = this.reflector.getAllAndOverride<readonly IWalnutAdminRealm[]>(
      WalnutAdminConstDecoratorAuthMetadataKey.REALM,
      targets,
    )
    const clientTypes = this.reflector.getAllAndOverride<readonly IWalnutAdminClientType[]>(
      WalnutAdminConstDecoratorAuthMetadataKey.CLIENT_TYPE,
      targets,
    )
    const authenticatedOnly = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorAuthMetadataKey.AUTHENTICATED_ONLY,
      targets,
    )
    const authFlow = this.reflector.getAllAndOverride<'login' | 'refresh'>(
      WalnutAdminConstDecoratorAuthMetadataKey.AUTH_FLOW,
      targets,
    )
    // `@Public` 本身是一个准入类别（K3.5 覆盖门禁的判据）：有它就不算「缺元数据」，
    // default-deny 也不该把公开端点按 fail-closed 拒绝。
    const publicMetadata = this.reflector.getAllAndOverride<unknown>(
      WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC,
      targets,
    )
    const isPublic = publicMetadata !== undefined && publicMetadata !== null

    if (
      realms === undefined &&
      clientTypes === undefined &&
      authenticatedOnly === undefined &&
      authFlow === undefined &&
      !isPublic
    ) {
      return null
    }

    return {
      realms: realms ?? [],
      clientTypes: clientTypes ?? [],
      authenticatedOnly: authenticatedOnly === true,
      authFlow: authFlow === 'login' || authFlow === 'refresh' ? authFlow : null,
      isPublic,
    }
  }

  /** 决策码 → 受控异常；entry 只会产生 40099 / 40122（其余按 40122 兜底） */
  private toException(code: WalnutAdminAuthAdmissionCode | undefined): Error {
    if (code === 40099) {
      // 40099 owner 仍是「消费声明的入口」；message 不回显原始 header 值。
      return new WalnutAdminExceptionRequestDataError(
        'Invalid clientType declaration on a client-type-scoped login entry',
      )
    }

    if (code === 40121) {
      // 40121 owner 是 admission policy / JWT 内核；RealmGuard 只在 all/default-deny
      // 下把 evaluateAccess 的 40121 映射成受控异常（K6 后无条件 enforce）。
      return new WalnutAdminExceptionClientMismatch()
    }

    return new WalnutAdminExceptionClientNotAllowed()
  }

  /**
   * observe：每次观察一条 `observe_total`；would_deny 再叠一条 `would_deny_total`。
   * enforce：拒绝记 `decision=deny`（不叠 would_deny，避免把真实拒绝算成「如果拒绝」）。
   */
  private recordDecision(
    stage: 'entry' | 'access',
    reason: IWalnutAdminAuthPolicyDecision['reason'],
    decision: Pick<IWalnutAdminAuthPolicyDecision, 'allow' | 'code'>,
    requestId?: string,
    mode: 'observe' | 'deny' = 'observe',
  ): void {
    if (decision.allow) {
      this.authMetrics?.recordAdmissionObserve({ stage, reason, decision: 'allow' })
      return
    }

    if (mode === 'deny') {
      this.authMetrics?.recordAdmissionObserve({ stage, reason, decision: 'deny' })
      this.logger.warn(
        `[AuthAdmissionDeny] stage=${stage} code=${decision.code ?? 40122} ` +
          `reason=${reason} requestId=${requestId ?? 'unknown'}`,
      )
      return
    }

    this.authMetrics?.recordAdmissionObserve({ stage, reason, decision: 'would_deny' })
    this.authMetrics?.recordAdmissionWouldDeny({ code: decision.code ?? 40122 })
    // 结构化字段只留受控枚举 + requestId；不落 token / session / deviceId / path。
    this.logger.warn(
      `[AuthAdmissionObserve] would_deny stage=${stage} code=${decision.code ?? 40122} ` +
        `reason=${reason} requestId=${requestId ?? 'unknown'}`,
    )
  }
}
