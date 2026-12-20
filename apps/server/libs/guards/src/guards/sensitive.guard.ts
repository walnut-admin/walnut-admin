import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  SetMetadata,
  UseGuards,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { AuthPasswordService } from '@walnut-server/auth'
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
 * 高风险 step-up 守卫（Round7）：校验绑定本次请求的一次性 `X-Sign-Ticket`；缺失 / 过期 / 重放 /
 * 绑定不符 → 40119 + 新 challenge（旧 15 分钟设备级授权不再读取）。verify 后带 ticket 重放。
 * Round8：仅显式声明 `reauthOperation` 的端点、且账号无可用 step-up 方式（如 OTP-only）时，
 * 才把同一请求内有效的一次性 reauth ticket 视为等价 proof（`assertReauthTicket` 只验不消费）；
 * 有可用方式仍 40119，未声明端点仍只认 ticket。
 */
@Injectable()
export class WalnutAdminGuardSensitive implements CanActivate {
  constructor(
    private readonly sensitiveService: SecuritySensitiveService,
    private readonly reflector: Reflector,
    // 仅 `reauthOperation` 端点会用到。未装配（纯单测 / 该模块未导出此 provider）时等价于
    // 不启用 reauth proof —— 仍严格走 `X-Sign-Ticket` step-up（fail-closed，不放宽）。
    @Optional() private readonly authPasswordService?: AuthPasswordService,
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

    // 只有端点显式声明 reauthOperation、且 AuthPasswordService 可解析时才尝试 reauth 等价；
    // 其余端点保持原 step-up（不读取 body.reauthToken）。
    const reauth =
      options.reauthOperation === undefined || this.authPasswordService === undefined
        ? undefined
        : { operation: options.reauthOperation, verifier: this.authPasswordService }

    return assertSensitiveTicket({
      context,
      request,
      user: request.user,
      level: options.level,
      operationType: options.type,
      sensitiveService: this.sensitiveService,
      ...(reauth === undefined ? {} : { reauth }),
    })
  }
}
