import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { SecuritySensitiveService } from '@walnut-server/security/sensitive/sensitive.service'
import { IWalnutAdminGuardRequireSensitiveOptions } from '@walnut-server/security/sensitive/sensitive.type'
import isNil from 'lodash/isNil.js'
import { assertSensitiveTicket, assertSensitiveUser } from './sensitive-step-up'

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

/**
 * 高风险 step-up 守卫（Round7）：校验**绑定到本次请求**的一次性 ticket（`X-Sign-Ticket`）。
 *
 * 没有 ticket / ticket 过期 / 重放 / 换 body / 换资源 / 换端点 / 跨用户 / 跨设备 → 40119，
 * `meta` 带新的 challengeId + 原因；旧的 15 分钟设备级授权键不再读取，遗留键也不放行。
 * 验证成功 → `POST /security/sensitive/verify` 返回 ticket → 客户端带 `X-Sign-Ticket` 重放一次。
 */
@Injectable()
export class WalnutAdminGuardSensitive implements CanActivate {
  constructor(
    private readonly sensitiveService: SecuritySensitiveService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get<IWalnutAdminGuardRequireSensitiveOptions>(
      WALNUT_ADMIN_REQUIRE_SENSITIVE_KEY,
      context.getHandler(),
    )

    if (isNil(options)) {
      return true
    }

    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    assertSensitiveUser(request.user)

    return assertSensitiveTicket({
      context,
      request,
      user: request.user,
      level: options.level,
      operationType: options.type,
      sensitiveService: this.sensitiveService,
    })
  }
}
