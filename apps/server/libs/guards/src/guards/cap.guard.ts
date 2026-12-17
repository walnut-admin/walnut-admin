import type { WalnutLockService } from '@walnut-server/lock'
import { CanActivate, ExecutionContext, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { AuthRefreshSharedService } from '@walnut-server/auth/modules/refresh/shared/refresh.shared.service'
import { AppTechCacheCapService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { getWalnutAdminCookieString } from '@walnut-server/cookie'
import { WalnutAdminExceptionRiskUnavailable } from '@walnut-server/exceptions/base/406'
import {
  WalnutAdminExceptionCapInteractionRequired,
  WalnutAdminExceptionCapRefreshRequired,
  WalnutAdminExceptionYouAreBot,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { SecurityCapService } from '@walnut-server/security/cap/cap.service'
import { SecurityRiskChallengeStateService } from '@walnut-server/security/risk/modules/challenge.service'
import {
  carrierSupportsCap,
  isWalnutAdminClientType,
  Realm,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import isNil from 'lodash/isNil.js'

import type { WalnutAdminCapFreeScope } from './cap.decorator'
import { isWellFormedCapJsToken, WalnutAdminConstDecoratorCapFreeKey } from './cap.decorator'
import { resolveGuardRequestClientType } from './client-profile'
import { resolveGuardDeviceId } from './device-id'
import { isWalnutAdminRiskFailClose, walnutAdminRiskRouteKey } from './risk.sensitivity'
import { isVerifiedNativeSessionRequest } from './verified-native-session'

/**
 * 读取 `X-Cap-Token` header（无 cookie jar 载体的 CAP token transport）。
 * 请求头名大小写不敏感；空串 / 非字符串 / 空数组视同缺失。
 */
function readCapTokenHeader(request: IWalnutAdminExpressRequest): string | undefined {
  const headers = request.headers
  if (headers === undefined || headers === null) {
    return undefined
  }

  const expected = WalnutAdminConstAuthHeaderKeys.CAP_TOKEN
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== expected) {
      continue
    }
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
    if (Array.isArray(value)) {
      const first = value.find(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      if (first !== undefined) {
        return first
      }
    }
  }

  return undefined
}

/**
 * `X-Cap-Token` 回落只在载体能力 / 声明端匹配且设备身份可信时接受（ADR 0044），
 * 不把裸 header 变成绕过签名 cookie 的通用通道：已登录看 AT `ct`；预认证看合法
 * 声明 + 可信设备（签名 cookie 或 `@NativePreAuth` + DeviceGuard verified header）。
 */
function canAcceptCapTokenHeader(
  request: IWalnutAdminExpressRequest,
  deviceId: string | undefined,
): boolean {
  if (deviceId === undefined) {
    return false
  }

  if (request.user !== undefined && request.user !== null) {
    return carrierSupportsCap(resolveGuardRequestClientType(request))
  }

  const declaration = request.auth?.declaration
  if (declaration === undefined || declaration === null || declaration.valid !== true) {
    return false
  }

  const clientType = declaration.clientType
  return (
    clientType !== null && isWalnutAdminClientType(clientType) && carrierSupportsCap(clientType)
  )
}

/**
 * CAP Guard —— 人机验证执行入口：`shouldChallenge=true` 时校验 CAP token 并标记
 * critical factors。40111 = 非 cap.js token；40116 = 需交互或缺凭据 + 策略要求挑战；
 * 40117 = 缺凭据/已过期，客户端无感刷新后重放。token transport：cookie CAPJS_TOKEN
 * 优先，缺失/签名错/空串时回落 X-Cap-Token（仅能力/声明匹配且设备可解析，ADR 0044）。
 * Risk 缺 decision 时敏感端点 40667，其余 fail-open + riskDegraded；认证前后各执行一次。
 */
@Injectable()
export class WalnutAdminGuardCap implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardCap.name)

  constructor(
    private readonly reflector: Reflector,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly cacheCapService: AppTechCacheCapService,
    private readonly challengeStateService: SecurityRiskChallengeStateService,
    /**
     * 准入 PDP（K3）：CAP 的「要不要做」由 `evaluateCap` 决策
     * （native 预认证 / 静态 override / 端级档位）。
     * `@Optional` 仅单测/最小上下文；缺失按最严处理（要求 CAP，fail-closed）。
     */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /** CAP 存储/校验服务（file 或 Redis 共享存储）；缺失按最严 fail-closed。 */
    @Optional()
    private readonly capService?: SecurityCapService,
    /**
     * `@CapFree('native')` 的 server-verified 原生会话来源（RT 行 clientType + device 匹配）。
     * `@Optional` 仅单测/最小上下文；缺失时没有原生证明 → 按最严要求 CAP（fail-closed）。
     */
    @Optional()
    private readonly authRefreshSharedService?: AuthRefreshSharedService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    // ============================================================
    // Step 1: CAP 义务判定（AuthPolicyService）
    // ============================================================

    const capFree = this.reflector.getAllAndOverride<WalnutAdminCapFreeScope>(
      WalnutAdminConstDecoratorCapFreeKey,
      [context.getHandler(), context.getClass()],
    )

    // 端点是否匿名可达（`@Public` 组合 JwtFree / JwtOptional）与请求是否带 AT。
    // 只用于把原生载体的已认证请求推迟到 post-auth CAP；
    // Public 端点仍按静态 override 判定，不因自报 Authorization 降档。
    const isPublic =
      this.reflector.getAllAndOverride<unknown>(WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC, [
        context.getHandler(),
        context.getClass(),
      ]) !== undefined
    const authorization = request.headers?.authorization
    const hasAccessToken = typeof authorization === 'string' && authorization !== ''

    // `@CapFree('native')` 只认服务端核实的原生会话事实（RT 行 clientType + device 匹配），
    // 绝不信任可伪造的 `x-client-type` 声明；其余端点仍由 policy 按声明/端档位判定。
    const verifiedNative =
      capFree === 'native'
        ? await isVerifiedNativeSessionRequest(request, this.authRefreshSharedService)
        : false

    // CAP 义务的唯一判定点在 AuthPolicyService（native 预认证 / 静态 override /
    // 端级档位）。guard 不再自己解析端策略：CAP / 设备 / 声明三组事实都由 policy
    // 组合；Postman / @CapFree 也由 decision 表达。
    const decision =
      this.authPolicyService === undefined
        ? {
            // 最小上下文（policy 未装配）：保留 @CapFree(true) / 已核实 native / Postman 的跳过，
            // 其余一律要求 CAP（fail-closed）。
            requireCap:
              capFree !== true &&
              !(capFree === 'native' && verifiedNative) &&
              request.isPostman !== true,
            reason: 'policy_read_failed' as const,
            source: 'policy-failure' as const,
          }
        : await this.authPolicyService.evaluateCap({
            stage: request.user === undefined || request.user === null ? 'pre-auth' : 'post-auth',
            subject:
              request.user === undefined || request.user === null
                ? null
                : {
                    realm: request.user.realm === Realm.APP ? Realm.APP : Realm.ADMIN,
                    clientType: resolveGuardRequestClientType(request),
                  },
            declaration: request.auth?.declaration ?? null,
            deviceVerified: request.auth?.device?.verified === true,
            verifiedNative,
            hasAccessToken,
            endpoint: {
              method: request.method ?? '',
              path: request.path ?? '',
              capFree: capFree ?? false,
              isPublic,
            },
            isPostman: request.isPostman === true,
          })

    if (!decision.requireCap) {
      this.logger.debug(`CAP skipped (${decision.source}: ${decision.reason})`)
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

    // 统一设备解析（浏览器只认签名 cookie；原生端仅在服务端权威通道事实上回落
    // x-device-id；`@NativePreAuth` 是服务端端点元数据）。缺失保持 undefined，
    // 缓存层使用显式 no-device 命名空间，不再把 undefined 强转成字面量 "undefined"。
    const nativePreAuth =
      this.reflector.getAllAndOverride<boolean>(
        WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH,
        [context.getHandler(), context.getClass()],
      ) === true
    const deviceId = resolveGuardDeviceId(request, { nativePreAuthEndpoint: nativePreAuth })

    // CAP token transport：cookie 优先，无可用 cookie 时回落 X-Cap-Token（ADR 0044）；
    // cookie-parser 坏签名返回 false（不是 undefined），存在性按可用字符串判，
    // 否则 false 会走到 createHash.update(false) 变成 50000。
    const cookieCapToken = getWalnutAdminCookieString(
      request,
      WalnutAdminConstCookieKeys.CAPJS_TOKEN,
    )
    const headerCapToken = canAcceptCapTokenHeader(request, deviceId)
      ? readCapTokenHeader(request)
      : undefined
    const capToken = cookieCapToken ?? headerCapToken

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
    this.logger.debug(`CAP verification passed - device: ${deviceId ?? 'no-device'}`)

    return true
  }

  // ============================================================
  // Private Methods
  // ============================================================

  /**
   * 验证 CAP Token（带缓存 + 分布式锁 + Double-check）
   */
  private async validateCapToken(capToken: string, deviceId: string | undefined): Promise<boolean> {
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
  private async verifyCapTokenWithLock(
    capToken: string,
    deviceId: string | undefined,
  ): Promise<boolean> {
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:CAP:${deviceId ?? 'no-device'}`

    try {
      return await this.lockService.runWithLock(
        lockKey,
        3000, // 3s 锁超时
        async () => {
          // Double-check 缓存
          const cachedResult = await this.cacheCapService.getCapTokenCache(deviceId, capToken)

          if (cachedResult !== null) {
            this.logger.debug(`CAP token double-check cache hit: ${deviceId ?? 'no-device'}`)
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
  private async performCapVerification(
    capToken: string,
    deviceId: string | undefined,
  ): Promise<boolean> {
    this.logger.log(`Starting CAP verification: ${deviceId ?? 'no-device'}`)

    // 40111 只在**形态非法**（非 `<id>:<vertoken>` 两段 hex）时抛：伪造/损坏凭据本地可判。
    // validateToken 抛异常 = 设施故障，success:false = 已消费/过期（cap.js 与「机器人」
    // 同形，且缓存窗口 20 分钟）—— 两者都返回 false 走 40116/40117 自愈，不冤枉用户。
    if (!isWellFormedCapJsToken(capToken)) {
      this.logger.warn(
        `CAP token is not a cap.js token (malformed/forged): ${deviceId ?? 'no-device'}`,
      )
      throw new WalnutAdminExceptionYouAreBot()
    }

    if (this.capService === undefined) {
      this.logger.error('CAP service unavailable; failing closed')
      return false
    }

    let success: boolean

    try {
      ;({ success } = await this.capService.validateToken(capToken))
    } catch (error: any) {
      this.logger.error(`CAP API call failed: ${error}`)
      return false
    }

    if (!success) {
      this.logger.warn(`CAP verification failed: ${deviceId ?? 'no-device'}`)
      return false
    }

    // 缓存验证结果（键绑定本轮通过校验的 token 指纹）
    await this.cacheCapService.setCapTokenCache(deviceId, capToken)

    this.logger.log(`CAP verification successful: ${deviceId ?? 'no-device'}`)
    return true
  }

  /**
   * 标记当前 Request 中的 critical factors 已通过验证。
   * 自动区分设备级（Pre Auth 只需 deviceId）与用户-设备级（Post Auth 需 userId + deviceId）因子。
   */
  private async markCriticalFactorsAsHandled(
    request: IWalnutAdminExpressRequest,
    deviceId: string | undefined,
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
