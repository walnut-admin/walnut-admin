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
import { WalnutAdminExceptionClientNotAllowed } from '@walnut-server/exceptions/business/auth'
import { AuthMetricsService } from '@walnut-server/observability'

/**
 * 准入守卫（JWT 之后 / post-auth Risk/CAP 之前），只做 realm / clientType 准入。
 * K1 全 observe；K2 在 `AUTH_ADMISSION_MODE=entry` 且 handler 带 `@AuthFlow('login')`
 * 时对匿名入口 enforce 40099 / 40122。refresh / OAuth callback / device/initial /
 * cap / sign / lang 继续 observe；已登录访问仍 observe（admin-web 零变化）。
 * 只读 `req.auth`，不读 `request.user`。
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

    const metadata = this.readMetadata(context)
    const stage = auth.subject === null ? 'entry' : 'access'

    const decision =
      auth.subject === null
        ? await this.authPolicyService.evaluateEntry({
            declaration: auth.declaration,
            metadata,
          })
        : this.authPolicyService.evaluateAccess({
            subject: auth.subject,
            realmFacts: auth.realmFacts,
            metadata,
          })

    // K2 entry enforce 的唯一判据：匿名 + `@AuthFlow('login')` + mode=entry。
    // refresh 的消费者是 AuthRefreshEntryGuard / policy，不在 RealmGuard 里 enforce。
    const enforceEntry =
      auth.subject === null &&
      metadata?.authFlow === 'login' &&
      this.authPolicyService.getAdmissionMode() === 'entry'

    if (!decision.allow && enforceEntry) {
      this.recordDecision(stage, decision.reason, decision, auth.requestId, 'deny')
      throw this.toException(decision.code)
    }

    this.recordDecision(stage, decision.reason, decision, auth.requestId)

    if (auth.subject !== null && auth.realmFacts === null) {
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

    if (
      realms === undefined &&
      clientTypes === undefined &&
      authenticatedOnly === undefined &&
      authFlow === undefined
    ) {
      return null
    }

    return {
      realms: realms ?? [],
      clientTypes: clientTypes ?? [],
      authenticatedOnly: authenticatedOnly === true,
      authFlow: authFlow === 'login' || authFlow === 'refresh' ? authFlow : null,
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
