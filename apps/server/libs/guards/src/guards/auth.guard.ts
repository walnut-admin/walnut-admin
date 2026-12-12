import type { ExecutionContext } from '@nestjs/common'
import { HttpException, Inject, Logger } from '@nestjs/common'

import { AuthGuard } from '@nestjs/passport'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookie } from '@walnut-server/cookie'
import { SysLogAuthSharedService } from '@walnut-server/system'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'

/**
 * Walnut Admin Auth Guard (Mixin Factory)
 */
export function WalnutAdminGuardAuth(strategy: string) {
  class WalnutAdminAuthGuardMixin extends AuthGuard(strategy) {
    protected readonly logger = new Logger(WalnutAdminGuardAuth.name)

    @Inject(SysLogAuthSharedService)
    private readonly logAuthSharedService: SysLogAuthSharedService

    constructor() {
      super()
    }

    override handleRequest<TUser = any>(
      err: any,
      user: TUser,
      _info: any,
      context: ExecutionContext,
    ): TUser {
      const req = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

      /** ===== success, just return user ===== */
      if (err === null && user !== null) {
        return user
      }

      /** ===== failed, record auth log and failed login risk ===== */
      const deviceId = getWalnutAdminCookie(req, WalnutAdminConstCookieKeys.DEVICE_ID)
      const identifier = req.identifier!

      const originMsg =
        err instanceof HttpException
          ? (err.getResponse() as IWalnutAdminResponseExceptionBase).errMsg
          : (err as Error).message

      const payloadAuthType = this.logAuthSharedService.getAuthLogTypeFromMetadata(context)

      // 只有服务层显式标记的**凭据校验失败**（口令错误 / 未知用户）才计入
      // identifier 维度锁定；handshake 未开始、协议/参数错误等一律不计。
      const countTowardsIdentifierLock =
        (err as { countTowardsIdentifierLock?: boolean } | null)?.countTowardsIdentifierLock ===
        true

      fireAndForget(
        this.logAuthSharedService.recordAuth({
          request: req,
          authType: payloadAuthType!,
          identifier,
          deviceId,
          success: false,
          errI18nMsg: originMsg,
          countTowardsIdentifierLock,
        }),
        this.logger,
        'record auth log (failed login)',
      )

      throw err
    }
  }

  return WalnutAdminAuthGuardMixin
}
