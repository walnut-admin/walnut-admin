import type { ExecutionContext, Type } from '@nestjs/common'
import type {
  ThrottlerLimitDetail,
  ThrottlerModuleOptions,
  ThrottlerRequest,
  ThrottlerStorage,
} from '@nestjs/throttler'
import { createHash } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { ModuleRef, Reflector } from '@nestjs/core'
import { ThrottlerGuard } from '@nestjs/throttler'
import { AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY } from '@walnut-server/auth'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import isNil from 'lodash/isNil.js'

/**
 * OPAQUE 口令登录的专用限流守卫。
 * 与全局 guard 的差异：tracker 为 `identifier + realIp`（换 deviceId 不重置，也不把
 * 多账号并进同一 IP 桶）；超限抛 42901（接口限流），不是默认的 42900。
 * 统一 start 的 body 是 `identifier`（可能是邮箱 / 手机号），tracker 先做 SHA-256 摘要，
 * 不把原始联系标识放进 tracker（Redis 键本身也由 throttler storage 再做摘要）。
 * 只读专用 `AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY`，不碰全局 `THROTTLE_SERVICE_KEY`。
 */
@Injectable()
export class AuthOpaqueLoginThrottleGuard extends ThrottlerGuard {
  constructor(
    options: ThrottlerModuleOptions,
    storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly moduleRef: ModuleRef,
  ) {
    super(options, storageService, reflector)
  }

  protected override async getTracker(req: IWalnutAdminExpressRequest): Promise<string> {
    const body = req.body as { userName?: unknown; identifier?: unknown } | undefined
    const userName = typeof body?.userName === 'string' ? body.userName : ''

    // 旧别名 / 统一 finish：body.userName 已是 canonical userName
    if (userName !== '') {
      return `${userName}:${req.realIp}`
    }

    // 统一 start：body.identifier 可能是邮箱 / 手机号，摘要后再进 tracker
    const identifier = typeof body?.identifier === 'string' ? body.identifier : ''
    if (identifier !== '') {
      const digest = createHash('sha256').update(identifier, 'utf8').digest('hex')
      return `identifier:${digest}:${req.realIp}`
    }

    return req.realIp
  }

  override async handleRequest(requestProps: ThrottlerRequest) {
    const { context } = requestProps

    // 专用键：全局 WalnutAdminGuardThrottler 只读 THROTTLE_SERVICE_KEY，不会把这里的
    // 4/60s 套到 realIp 维度（否则多账号共用出口 IP 第 5 次登录就 42900）。
    let { limit, ttl, blockDuration } = requestProps

    const TargetService = this.reflector.getAllAndOverride<
      Type<IWalnutAdminThrottleConfigProvider>
    >(AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY, [context.getHandler(), context.getClass()])

    if (!isNil(TargetService)) {
      const service = this.moduleRef.get<IWalnutAdminThrottleConfigProvider>(TargetService, {
        strict: false,
      })

      if (!isNil(service)) {
        const dynamicLimit = await service.getThrottleLimit()
        const dynamicTtl = await service.getThrottleTtl()

        if (Number.isFinite(dynamicLimit)) {
          limit = dynamicLimit
        }

        // blockDuration 与动态 ttl 同步：否则封禁窗口仍是全局 10s
        if (Number.isFinite(dynamicTtl)) {
          ttl = dynamicTtl * 1000
          blockDuration = ttl
        }
      }
    }

    return super.handleRequest({ ...requestProps, limit, ttl, blockDuration })
  }

  protected override async throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new WalnutAdminExceptionTooManyRequestsRateLimited({
      meta: { retryAfterSec: detail.timeToBlockExpire },
    })
  }
}
