import type { ThrottlerModuleOptions, ThrottlerRequest } from '@nestjs/throttler'
import type { IOtpType } from '@walnut/contract/identity'
import { Injectable, Logger, Type } from '@nestjs/common'
import { ModuleRef, Reflector } from '@nestjs/core'
import { ThrottlerGuard, ThrottlerStorage } from '@nestjs/throttler'
import { WalnutAdminConstSysUserIdentityType } from '@walnut/contract/identity'
import { normalizeLoginIdentifier } from '@walnut/utils'
import isNil from 'lodash/isNil.js'
import { otpType } from '../const/otp.const'
import { OTP_THROTTLE_SERVICE_KEY } from './otp-throttle.const'

// Note: IWalnutAdminOtpThrottleConfigProvider interface has been moved to @walnut-server/types/walnut-admin/guard.d.ts
// as IWalnutAdminOtpThrottleConfigProvider

/**
 * 解析本次请求的 OTP 通道（email/sms）：body.type（OTP 登录）或
 * path param.type（身份绑定 check，emailAddress/phoneNumber）。
 * 后者 body 只有 identifier，旧实现因此静默落到全局 throttle。
 */
export function resolveOtpThrottleType(request: {
  body?: unknown
  params?: unknown
}): IOtpType | undefined {
  const bodyType = (request.body as { type?: unknown } | undefined)?.type

  if (
    typeof bodyType === 'string' &&
    (Object.values(otpType) as readonly string[]).includes(bodyType)
  ) {
    return bodyType as IOtpType
  }

  const paramType = (request.params as { type?: unknown } | undefined)?.type

  if (paramType === WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS) {
    return otpType.EMAIL
  }

  if (paramType === WalnutAdminConstSysUserIdentityType.PHONE_NUMBER) {
    return otpType.SMS
  }

  return undefined
}

/**
 * Throttler Guard for OTP module
 * Dynamically applies rate limits based on request body type (email/sms)
 */
@Injectable()
export class OtpThrottleGuard extends ThrottlerGuard {
  // @nestjs/throttler 6.7 起基类声明 protected logger（Nest 12 类型检查要求可见性一致）
  protected override readonly logger = new Logger(OtpThrottleGuard.name)

  constructor(
    options: ThrottlerModuleOptions,
    storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly moduleRef: ModuleRef,
  ) {
    super(options, storageService, reflector)
  }

  protected override async getTracker(req: IWalnutAdminExpressRequest): Promise<string> {
    // Use identifier (email/phone) + IP as tracker。
    // tracker 必须用**规范化后的标识**：`+86` / 空格 / 大小写等价写法不能各拿一份配额
    // （计划 §3.9）。非法标识回落原文，40099 由入口/服务层抛出。
    const body = req.body as { identifier?: string } | undefined
    const identifier = body?.identifier
    const ip = req.realIp

    if (identifier === undefined || identifier === '') {
      // 身份自助 send-code 无 body identifier：已登录请求按 userId+IP 分桶，
      // 未登录 / 其它 OTP 入口缺失标识时仍回落 IP。
      const userId = (req.user as { userId?: string } | undefined)?.userId
      return userId !== undefined && userId !== '' ? `${userId}:${ip}` : ip
    }

    const type = resolveOtpThrottleType(req)

    if (type !== undefined) {
      const normalized = normalizeLoginIdentifier(type, identifier)

      if (normalized.ok) {
        return `${normalized.value}:${ip}`
      }
    }

    return `${identifier}:${ip}`
  }

  override async handleRequest(requestProps: ThrottlerRequest) {
    const { context } = requestProps
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    // 动态 ttl 同步覆盖 blockDuration（与 WalnutAdminGuardThrottler 同口径）——
    // 否则封禁窗口仍是全局 ttl，600s 的 sendTtl 只约束计数窗不约束封禁。
    let { limit, ttl, blockDuration } = requestProps

    // Get the service from metadata (shared symbol exported by otp.decorator)
    const TargetService = this.reflector.getAllAndOverride<
      Type<IWalnutAdminOtpThrottleConfigProvider>
    >(OTP_THROTTLE_SERVICE_KEY, [context.getHandler(), context.getClass()])

    if (!isNil(TargetService)) {
      const service = this.moduleRef.get<IWalnutAdminOtpThrottleConfigProvider>(TargetService, {
        strict: false,
      })

      if (!isNil(service)) {
        // body.type（OTP 登录）或 path param.type（身份绑定 check）
        const type = resolveOtpThrottleType(request)

        // Apply dynamic config if type is valid
        if (type !== undefined) {
          try {
            const dynamicLimit = await service.getThrottleLimit(type)
            const dynamicTtl = await service.getThrottleTtl(type)

            if (Number.isFinite(dynamicLimit)) {
              limit = dynamicLimit
            }

            if (Number.isFinite(dynamicTtl)) {
              ttl = dynamicTtl * 1000 // Convert to milliseconds
              blockDuration = ttl
            }

            this.logger.debug(
              `[OTP Throttle] ${type} ?limit=${limit}, ttl=${ttl}, blockDuration=${blockDuration}`,
            )
          } catch (error) {
            this.logger.error(`Failed to get throttle config for ${type}:`, error)
          }
        }
      }
    }

    return super.handleRequest({
      ...requestProps,
      limit,
      ttl,
      blockDuration,
    })
  }
}
