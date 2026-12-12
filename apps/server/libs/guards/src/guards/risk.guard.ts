import type { WalnutAdminRiskDegradedReason } from './risk.sensitivity'
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie, getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { WalnutAdminExceptionRiskUnavailable } from '@walnut-server/exceptions/base/406'
import { SecurityRiskRateService } from '@walnut-server/security/risk/modules/rate.service'
import { SecurityRiskService } from '@walnut-server/security/risk/risk.service'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'
import { Recordable } from 'easy-fns-ts'
import isNil from 'lodash/isNil.js'
import { resolveWalnutAdminRiskSensitivity, walnutAdminRiskRouteKey } from './risk.sensitivity'

/**
 * Risk Guard —— 风险评估（只评估，不拦截）。认证前评估 IP / Device / Location /
 * Rate / FailedLogin，认证后补 User / UserDevice，合并后写入 `request.risk`；
 * CAP Guard 读 decision 执行拦截。降级按端点敏感度分级（清单真源 `./risk.sensitivity.ts`）：
 * - 敏感端点（凭据面：登录/注册/重置口令/OTP·MFA 校验/签发刷新/`security/sign/*`）
 * ⇒ fail-close，受控 40667；
 * - 其余 ⇒ fail-open，把原因写进 `request.riskDegraded`，成功拦截器透出 `meta.riskDegraded`。
 * 不做全局 fail-close：本仓没有风控 SLA，全关等于把风控服务变成全站单点。
 */
@Injectable()
export class WalnutAdminGuardRisk implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardRisk.name)

  constructor(
    private readonly riskService: SecurityRiskService,
    private readonly rateService: SecurityRiskRateService,
    /**
     * 准入 PDP（K3）：端点敏感度 / 设备事实 → 是否评估 + fail-close 分级的决策。
     * `@Optional` 只为单测/最小上下文；缺失时按 `risk.sensitivity.ts` 直判（与旧行为一致）。
     */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
  ) {}

  /**
   * 风控不可用时的收口—— 分级：敏感端点 fail-close，其余 fail-open + 留痕。
   * 调用点只有三处：pre-auth 无 deviceId、post-auth 无 deviceId、评估抛未知异常。
   * 返 true 的语义是「放行但已经留痕」，调用方直接 return 它。
   */
  private degradeOrReject(
    request: IWalnutAdminExpressRequest,
    reason: WalnutAdminRiskDegradedReason,
    failClose: boolean,
  ): true {
    if (failClose) {
      const routeKey = walnutAdminRiskRouteKey(request.method, request.path)
      const matched = resolveWalnutAdminRiskSensitivity(request.method, request.path)
      this.logger.error(
        `Risk unavailable on fail-close endpoint (${routeKey}): ${reason} — ${matched?.reason ?? 'unclassified'}`,
      )
      throw new WalnutAdminExceptionRiskUnavailable(`${reason} @ ${routeKey}`)
    }

    // fail-open + 留痕：request.riskDegraded 由成功拦截器透出为 meta.riskDegraded
    request.riskDegraded = reason
    this.logger.warn(
      `Risk unavailable, degraded to fail-open (${walnutAdminRiskRouteKey(request.method, request.path)}): ${reason}`,
    )

    return true
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    // 端点敏感度是降级分级的真源（risk.sensitivity.ts）；policy 只消费这个事实。
    const sensitivity = resolveWalnutAdminRiskSensitivity(request.method, request.path)
    const failClose = sensitivity?.sensitivity === 'fail-close'

    try {
      const userId = request.user?.userId
      // policy 模式优先 context.device（已验证），否则回落 header（仅评分）；
      // legacy 模式保持旧分支：只读 DEVICE_ID cookie。
      const obligationsMode = this.authPolicyService?.getObligationsMode() ?? 'legacy'
      const contextDevice = request.auth?.device ?? null
      const verifiedDeviceId =
        contextDevice !== null && contextDevice.verified === true
          ? contextDevice.deviceId
          : undefined
      const deviceId =
        obligationsMode === 'policy'
          ? (verifiedDeviceId ?? getWalnutAdminDeviceId(request))
          : getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID) || undefined

      const riskDecision =
        this.authPolicyService === undefined
          ? { evaluate: deviceId !== undefined, failClose, allow: !failClose }
          : this.authPolicyService.evaluateRisk({
              method: request.method,
              path: request.path,
              device:
                deviceId === undefined
                  ? null
                  : { deviceId, verified: verifiedDeviceId !== undefined },
              sensitivity: failClose ? 'fail-close' : 'fail-open',
            })

      const ip = request.realIp
      // TODO identifier
      const reqBody = request.body as Recordable
      const identifier =
        (reqBody?.userName as string) ||
        (reqBody?.emailAddress as string) ||
        (reqBody?.phoneNumber as string)

      const startTime = AppDayjs().valueOf()

      // ============================================================
      // Case 1: Pre-authentication (no userId)
      // ============================================================

      if (isNil(userId)) {
        this.logger.debug('Risk evaluation: Pre Auth stage')

        // rate collect
        if (!request._riskPreAuthCollected) {
          this.logger.debug('[Rate Collect] Pre-Auth - First time')
          fireAndForget(
            this.rateService.collectPreAuth(request.path, ip, deviceId ?? ''),
            this.logger,
            'risk rate collect (pre-auth)',
          )
          request._riskPreAuthCollected = true // 标记已执行
        } else {
          this.logger.debug('[Rate Skip] Pre-Auth - Already collected')
        }

        if (deviceId === undefined || deviceId === '' || !riskDecision.evaluate) {
          // 不能评估（没有 deviceId）≠ 放行。敏感端点 fail-close（40667），
          // 其余端点 fail-open + meta.riskDegraded 留痕。
          this.logger.warn('No deviceId available, skipping Pre Auth risk evaluation')
          return this.degradeOrReject(request, 'no-device-id', riskDecision.failClose)
        }

        // 生成综合风险决策（仅 Pre Auth）
        const comprehensive = await this.riskService.evaluateComprehensivePreAuth({
          ip,
          deviceId,
          identifier,
        })

        request.risk = {
          comprehensive,
          timestamp: AppDayjs().valueOf(),
          evaluationDuration: AppDayjs().valueOf() - startTime,
        }

        // （产品口径「风险只触发 CAP 升级，不做阻塞」）：阻塞腿
        // 已随 recommendation.shouldBlock 一并摘除 —— 风险结果由 CAP guard 消费
        // （shouldChallenge → 40116/40117），本 guard 不再自行拒绝请求。

        this.logger.debug(
          `Pre Auth risk evaluation completed - Score: ${comprehensive.overallScore}, ` +
            `Level: ${comprehensive.overallLevel}, ShouldChallenge: ${comprehensive.recommendation.shouldChallenge}`,
        )

        return true
      }

      // ============================================================
      // Case 2: Post-authentication (has userId)
      // ============================================================

      this.logger.debug('Risk evaluation: Post Auth stage')

      if (!request._riskPostAuthCollected) {
        this.logger.debug('[Rate Collect] Post-Auth')
        fireAndForget(
          this.rateService.collectPostAuth(request.path, userId),
          this.logger,
          'risk rate collect (post-auth)',
        )
        request._riskPostAuthCollected = true // 标记已执行
      } else {
        this.logger.debug('[Rate Skip] Post-Auth - Already collected')
      }

      // 必须复用 Pre Auth 结果
      const preAuth = request.risk?.comprehensive?.preAuth
      if (isNil(preAuth)) {
        this.logger.warn('No Pre Auth result found, creating empty Pre Auth result')
        // Create empty Pre Auth result if missing (in case Pre Auth Guard was bypassed)
        // This shouldn't normally happen, but is a defensive measure
      }

      if (deviceId === undefined || deviceId === '' || !riskDecision.evaluate) {
        // 同 pre-auth —— 敏感端点 fail-close，其余 fail-open + 留痕
        this.logger.warn('No deviceId available, skipping Post Auth risk evaluation')
        return this.degradeOrReject(request, 'no-device-id', riskDecision.failClose)
      }

      // 合并 Pre Auth + Post Auth，生成综合风险决策
      const comprehensive = await this.riskService.evaluateComprehensivePostAuth({
        preAuth,
        userId,
        deviceId,
        ip,
      })

      // 更新 request.risk（合并结果）
      request.risk = {
        comprehensive,
        timestamp: AppDayjs().valueOf(),
        evaluationDuration: AppDayjs().valueOf() - startTime,
      }

      // 同 Pre Auth —— 风险只由 CAP guard 升级验证，不做阻塞

      this.logger.debug(
        `Post Auth risk evaluation completed - Score: ${comprehensive.overallScore}, ` +
          `Level: ${comprehensive.overallLevel}, ShouldChallenge: ${comprehensive.recommendation.shouldChallenge}`,
      )

      return true
    } catch (error) {
      // 受控 HTTP 异常（如未来接入的 RiskTooHigh 40666）必须放行到全局异常
      // 过滤器，不能被「优雅降级」吞成 20000；未知异常仍按降级放行。
      if (error instanceof HttpException) {
        throw error
      }

      // 评估失败时的收口：旧实现一律 `return true` ⇒ 风控服务一挂，
      // 机器人防护在**所有**端点静默缺席（含登录 / 刷新凭据）。现在按端点分级：
      // 敏感端点 40667 fail-close，其余 fail-open + meta.riskDegraded 留痕。
      this.logger.error(error)
      return this.degradeOrReject(request, 'risk-evaluation-failed', failClose)
    }
  }
}
