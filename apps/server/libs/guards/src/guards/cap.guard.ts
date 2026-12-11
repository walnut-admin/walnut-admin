import type { WalnutLockService } from '@walnut-server/lock'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { CanActivate, ExecutionContext, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { AuthClientPolicyService } from '@walnut-server/auth/modules/client/client-policy.service'
import { AppTechCacheCapService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie, getWalnutAdminCookieString } from '@walnut-server/cookie'
import { WalnutAdminExceptionRiskUnavailable } from '@walnut-server/exceptions/base/406'
import {
  WalnutAdminExceptionCapInteractionRequired,
  WalnutAdminExceptionCapRefreshRequired,
  WalnutAdminExceptionYouAreBot,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { AppCapJS } from '@walnut-server/security/cap/cap.service'
import { SecurityRiskChallengeStateService } from '@walnut-server/security/risk/modules/challenge.service'
import isNil from 'lodash/isNil.js'

import { isWellFormedCapJsToken, WalnutAdminConstDecoratorCapFreeKey } from './cap.decorator'
import { resolveGuardRequestClientType } from './client-profile'
import { isWalnutAdminRiskFailClose, walnutAdminRiskRouteKey } from './risk.sensitivity'

/**
 * CAP Guard —— 人机验证执行入口：读 Risk Guard 的 recommendation，
 * `shouldChallenge=true` 时执行验证，成功后标记 critical factors。
 * 三种错误语义都真实可达：
 * - 40111：cookie 值不是 cap.js token（伪造/损坏），本地唯一可证信号；
 * - 40116：需要用户显式交互（新设备、高风险）或凭据缺失 + 策略要求挑战；
 * - 40117：凭据缺失/已被 cap.js 判过期（一次性 token 已消费），客户端无感刷新后重放。
 * Risk guard 没留下 decision 时按端点分级：敏感端点 40667 fail-close，其余 fail-open +
 * `request.riskDegraded` 留痕。同一个类在认证前后各执行一次，只读 recommendation 并执行。
 */
@Injectable()
export class WalnutAdminGuardCap implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardCap.name)

  constructor(
    private readonly reflector: Reflector,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly cacheCapService: AppTechCacheCapService,
    private readonly challengeStateService: SecurityRiskChallengeStateService,
    /** 端级安全档位（@Optional 仅单测/最小上下文；缺失按 admin-web 最严） */
    @Optional()
    private readonly clientPolicyService?: AuthClientPolicyService,
  ) {}

  private async resolveClientPolicy(clientType: IWalnutAdminClientType) {
    if (this.clientPolicyService === undefined) {
      return null
    }

    try {
      return await this.clientPolicyService.resolveByClientType(clientType)
    } catch (error) {
      this.logger.warn(
        `Failed to resolve client policy for ${clientType}, enforcing CAP: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return null
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    // ============================================================
    // Step 1: 检查是否跳过 CAP 验证
    // ============================================================

    // 噪声过滤，**不是安全边界** —— isPostman 已被 isDev 门住（生产恒 false），权威说明见 apps/api/src/middleware/src/user-agent.middleware.ts 的 isPostmanRuntimeRequest。
    if (request.isPostman) {
      this.logger.debug('Skipping CAP for Postman Runtime request')
      return true
    }

    const capFree = this.reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorCapFreeKey, [
      context.getHandler(),
      context.getClass(),
    ])

    if (capFree) {
      this.logger.debug('Skipping CAP for endpoint')
      return true
    }

    // 端级档位 —— `require_cap=false` 的端（原生端 / 桌面壳）
    // 不执行人机验证。已登录请求的 clientType 取 AT claim（权威）；未登录取声明，
    // 非法声明回落 admin-web（默认 require_cap=true，fail-closed）。
    const clientType = resolveGuardRequestClientType(request)
    const clientPolicy = await this.resolveClientPolicy(clientType)
    if (clientPolicy !== null && clientPolicy.status && !clientPolicy.requireCap) {
      this.logger.debug(`CAP skipped: client ${clientType} does not require CAP`)
      return true
    }

    // ============================================================
    // Step 2: 读取 Risk Guard 的风险决策
    // ============================================================

    const recommendation = request.risk?.comprehensive?.recommendation

    // 守卫链第三腿：Risk guard 没留下 decision 时旧实现无条件放行，与 risk.guard 的
    // `return true` 叠加成「风控一挂 ⇒ 机器人防护完全不执行」。现在同口径分级：
    // 敏感端点 40667 fail-close，其余 fail-open + 留痕；即使 Risk guard 被挪走也不裸奔。
    if (recommendation === undefined) {
      if (isWalnutAdminRiskFailClose(request.method, request.path)) {
        const routeKey = walnutAdminRiskRouteKey(request.method, request.path)
        this.logger.error(`No risk decision on fail-close endpoint (${routeKey}), rejecting`)
        throw new WalnutAdminExceptionRiskUnavailable(`risk-recommendation-missing @ ${routeKey}`)
      }

      // 不覆盖 risk.guard 已经写下的更具体原因（no-device-id / risk-evaluation-failed）——
      // 这里的 'risk-recommendation-missing' 只在「risk guard 根本没跑过」时才该出现
      request.riskDegraded ??= 'risk-recommendation-missing'
      this.logger.warn('No risk evaluation found, allowing request (meta.riskDegraded set)')
      return true
    }

    // ============================================================
    // Step 3: CAP token 硬校验（必须先于 shouldChallenge）
    // ============================================================

    // `cookie-parser` 对「带 s: 前缀但签名错」的值返回 **false**（不是 undefined），
    // 所以「存在性」必须按**可用字符串**判，不能只判 isNil —— 否则 false 会一路走到
    // `createHash.update(false)` 抛 ERR_INVALID_ARG_TYPE，变成 HTTP 200 + body.code 50000。
    const capToken = getWalnutAdminCookieString(request, WalnutAdminConstCookieKeys.CAPJS_TOKEN)

    // --- Token 缺失（含签名错 / 空串的畸形 cookie）---
    if (isNil(capToken)) {
      this.logger.warn(
        `CAP token missing or malformed, shouldChallenge=${recommendation.shouldChallenge}`,
      )

      // 即使当前策略不要求 challenge，也不能视为已验证
      if (recommendation.shouldChallenge) {
        throw new WalnutAdminExceptionCapInteractionRequired() // 40116
      }

      // 策略降级场景：允许无感刷新，但不能直接放行
      throw new WalnutAdminExceptionCapRefreshRequired() // 40117
    }

    // deviceId 沿用旧读取器（返回 false 时只会退化成缓存键里的 "false"，不参与哈希）；
    // 判空退化登记为 / CAP-9，本轮 不改
    const deviceId = getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)

    // --- Token 存在，校验有效性 ---
    const isValid = await this.validateCapToken(capToken, deviceId)

    if (!isValid) {
      this.logger.warn(`Invalid CAP token, shouldChallenge=${recommendation.shouldChallenge}`)

      if (recommendation.shouldChallenge) {
        throw new WalnutAdminExceptionCapInteractionRequired() // 40116
      }

      throw new WalnutAdminExceptionCapRefreshRequired() // 40117
    }

    // --- Token 有效，标记 critical factors 为已处理 ---
    await this.markCriticalFactorsAsHandled(request, deviceId)

    // ============================================================
    // Step 4: Token 合法后，return true
    // ============================================================

    // Token 有效且无需额外验证，通过
    // capToken 是客户端凭据（可重放），不得入日志；deviceId 在本文其余 debug
    // 日志里已经是定位口径不变。
    this.logger.debug(`CAP verification passed - device: ${deviceId}`)

    return true
  }

  // ============================================================
  // Private Methods
  // ============================================================

  /**
   * 验证 CAP Token（带缓存 + 分布式锁 + Double-check）
   */
  private async validateCapToken(capToken: string, deviceId: string): Promise<boolean> {
    // 1. 快速路径：检查缓存（缓存键 = deviceId + token 指纹，跨设备移植的 token 不命中）
    const cachedResult = await this.cacheCapService.getCapTokenCache(deviceId, capToken)

    if (cachedResult !== null) {
      this.logger.debug(`CAP token cache hit: ${deviceId}`)
      return cachedResult
    }

    // 2. 缓存未命中，使用分布式锁防止并发
    return this.verifyCapTokenWithLock(capToken, deviceId)
  }

  /**
   * 使用分布式锁验证 CAP Token
   */
  private async verifyCapTokenWithLock(capToken: string, deviceId: string): Promise<boolean> {
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:CAP:${deviceId}`

    try {
      return await this.lockService.runWithLock(
        lockKey,
        3000, // 3s 锁超时
        async () => {
          // Double-check 缓存
          const cachedResult = await this.cacheCapService.getCapTokenCache(deviceId, capToken)

          if (cachedResult !== null) {
            this.logger.debug(`CAP token double-check cache hit: ${deviceId}`)
            return cachedResult
          }

          // 执行真正的验证
          return this.performCapVerification(capToken, deviceId)
        },
      )
    } catch (error: any) {
      this.logger.error(`CAP verification error: ${error}`)
      throw error
    }
  }

  /**
   * 执行实际的 CAP 验证（调用第三方 API）
   */
  private async performCapVerification(capToken: string, deviceId: string): Promise<boolean> {
    this.logger.log(`Starting CAP verification: ${deviceId}`)

    // 40111 只在**形态非法**（非 `<id>:<vertoken>` 两段 hex）时抛：伪造/损坏凭据本地可判。
    // validateToken 抛异常 = 设施故障，success:false = 已消费/过期（cap.js 与「机器人」
    // 同形，且缓存窗口 20 分钟）—— 两者都返回 false 走 40116/40117 自愈，不冤枉用户。
    if (!isWellFormedCapJsToken(capToken)) {
      this.logger.warn(`CAP token is not a cap.js token (malformed/forged): ${deviceId}`)
      throw new WalnutAdminExceptionYouAreBot()
    }

    let success: boolean

    try {
      ;({ success } = await AppCapJS.validateToken(capToken))
    } catch (error: any) {
      this.logger.error(`CAP API call failed: ${error}`)
      return false
    }

    if (!success) {
      this.logger.warn(`CAP verification failed: ${deviceId}`)
      return false
    }

    // 缓存验证结果（键绑定本轮通过校验的 token 指纹）
    await this.cacheCapService.setCapTokenCache(deviceId, capToken)

    this.logger.log(`CAP verification successful: ${deviceId}`)
    return true
  }

  /**
   * 标记当前 Request 中的 critical factors 已通过验证。
   * 自动区分设备级（Pre Auth 只需 deviceId）与用户-设备级（Post Auth 需 userId + deviceId）因子。
   */
  private async markCriticalFactorsAsHandled(
    request: IWalnutAdminExpressRequest,
    deviceId: string,
  ): Promise<void> {
    const recommendation = request.risk?.comprehensive?.recommendation
    const criticalFactors = recommendation?.criticalFactors

    if (!criticalFactors || criticalFactors.length === 0) {
      this.logger.debug('No critical factors to mark')
      return
    }

    // 获取 userId（可能为 undefined）
    const userId = request.user?.userId as string

    // ============ 批量标记所有 critical factors ============

    // 使用新的通用 API，会自动判断因子类型
    const promises = criticalFactors.map(async (factor) =>
      this.challengeStateService.markChallengeHandled(
        factor,
        { deviceId, userId, ip: request.realIp }, // Pre Auth 时为 undefined，Post Auth 时有值
      ),
    )

    await Promise.all(promises)

    this.logger.log(
      `Marked ${criticalFactors.length} critical factors as handled after CAP verification - ` +
        `Device: ${deviceId}, User: ${userId || 'N/A'}, ` +
        `Factors: [${criticalFactors.join(', ')}]`,
    )
  }
}
