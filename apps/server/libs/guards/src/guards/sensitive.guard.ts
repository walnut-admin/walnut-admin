import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'

import { getWalnutAdminCookie } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionSensitiveVerificationFailed,
} from '@walnut-server/exceptions/business/auth'
import { getOperationStrategy } from '@walnut-server/security/sensitive/sensitive.config'
import { SecuritySensitiveService } from '@walnut-server/security/sensitive/sensitive.service'
import { IWalnutAdminGuardRequireSensitiveOptions } from '@walnut-server/security/sensitive/sensitive.type'
import isNil from 'lodash/isNil.js'
import { resolveGuardDeviceId } from './device-id'

const WALNUT_ADMIN_REQUIRE_SENSITIVE_KEY = Symbol('WALNUT_ADMIN_CONST_DECORATOR_REQUIRE_SENSITIVE')

/**
 * Decorator to mark an endpoint as requiring sensitive operation verification
 */
export function WalnutAdminGuardRequireSensitive(
  options: IWalnutAdminGuardRequireSensitiveOptions,
) {
  return applyDecorators(
    SetMetadata(WALNUT_ADMIN_REQUIRE_SENSITIVE_KEY, options),
    UseGuards(WalnutAdminGuardSensitive),
  )
}

@Injectable()
export class WalnutAdminGuardSensitive implements CanActivate {
  constructor(
    private readonly sensitiveService: SecuritySensitiveService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const user = request.user

    // 设备身份走统一 helper：签名 cookie 优先；已登录的非浏览器端（app realm 的原生
    // 载体）从 x-device-id 回落 —— 与 CAP / Lock / MFA 同一个来源门控，禁止浏览器
    // 用自报 header 绕过 cookie 绑定。回退保留旧 cookie 读取以兼容最小单测桩。
    const deviceId =
      resolveGuardDeviceId(request) ??
      getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)

    // Get decorator options
    const options = this.reflector.get<IWalnutAdminGuardRequireSensitiveOptions>(
      WALNUT_ADMIN_REQUIRE_SENSITIVE_KEY,
      context.getHandler(),
    )

    if (isNil(options)) {
      return true
    }

    if (!user) {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // Check if user has permission for this security level (with deviceId)
    const hasPermission = await this.sensitiveService.hasPermission(
      user.userId,
      deviceId,
      options.level,
    )

    if (!hasPermission) {
      const strategy = getOperationStrategy(options.level, options.type)

      const meta = await this.sensitiveService.checkVerificationStatus(
        user.userId,
        deviceId,
        options.level,
        strategy.supportedMethods,
      )

      // 40119 挑战必须携带 `level` / `operationType`：`POST /security/sensitive/verify`
      // 两者必填，而客户端无法从响应或自己的请求推导（只存在于守卫的服务端元数据）。
      // 缺键只能猜，遇到别的 level 会静默失败。
      throw new WalnutAdminExceptionSensitiveVerificationFailed({
        meta: { ...meta, level: options.level, operationType: options.type },
      })
    }

    return true
  }
}
