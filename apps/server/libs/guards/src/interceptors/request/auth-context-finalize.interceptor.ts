import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import type { Observable } from 'rxjs'
import { Injectable, Logger } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { freezeAuthContext } from '@walnut-server/auth/modules/context/auth-context.writer'
import {
  WalnutAdminConstDecoratorJwtFreeKey,
  WalnutAdminConstDecoratorJwtOptionalKey,
} from '@walnut-server/auth/modules/jwt/jwt-access.guard'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'

/**
 * 请求级 `AuthContext` 的冻结点（K0）：handler 前 Object.freeze，之后任何写入都是 bug。
 *
 * 不变量（auth-kernel-refactor-plan §1.2.4）：受保护 handler 缺 subject → 40101；
 * subject 存在但 realmFacts 缺失 → 40101；无 `req.auth` 时 no-op（删中间件即回滚）。
 * K0 零行为保护：subject 断言只在 stage='post-auth' 时生效 —— K0 恒 pre-auth，
 * K1 由 JWT strategy 写 subject + 推进 stage 后才启用。
 */
@Injectable()
export class AuthContextFinalizeInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuthContextFinalizeInterceptor.name)

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle()
    }

    const request = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
    const auth = request?.auth

    if (auth === undefined || auth === null) {
      return next.handle()
    }

    const jwtFree = this.reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorJwtFreeKey, [
      context.getHandler(),
      context.getClass(),
    ])
    const jwtOptional = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorJwtOptionalKey,
      [context.getHandler(), context.getClass()],
    )
    const anonymousHandler = jwtFree === true || jwtOptional === true

    if (!anonymousHandler && auth.stage === 'post-auth' && auth.subject === null) {
      this.logger.error(
        `AuthContext invariant violated: protected handler reached post-auth without subject ` +
          `(requestId=${auth.requestId})`,
      )
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    if (auth.subject !== null && auth.realmFacts === null) {
      this.logger.error(
        `AuthContext invariant violated: subject present without realmFacts ` +
          `(requestId=${auth.requestId})`,
      )
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    freezeAuthContext(auth)

    return next.handle()
  }
}
