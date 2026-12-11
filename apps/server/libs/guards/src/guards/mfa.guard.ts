import type { IWalnutAdminClientType } from '@walnut/contract'
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { AuthClientPolicyService } from '@walnut-server/auth/modules/client/client-policy.service'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { getWalnutAdminCookie } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionMfaRequired,
  WalnutAdminExceptionMfaVerifyFailed,
} from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { resolveGuardRequestClientType } from './client-profile'

const WalnutAdminConstDecoratorMFAKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_MFA_FREE')

export function WalnutAdminGuardMFAFree() {
  return SetMetadata(WalnutAdminConstDecoratorMFAKey, true)
}

@Injectable()
export class WalnutAdminGuardMFA implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardMFA.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheMfaService: AppTechCacheMfaService,
    /** P1-7：端级安全档位（@Optional 仅单测/最小上下文；缺失按 admin-web 基线） */
    @Optional()
    private readonly clientPolicyService?: AuthClientPolicyService,
  ) {}

  private async isMfaRequiredForClient(request: IWalnutAdminExpressRequest): Promise<boolean> {
    if (this.clientPolicyService === undefined) {
      return false
    }

    const clientType: IWalnutAdminClientType = resolveGuardRequestClientType(request)

    try {
      const policy = await this.clientPolicyService.resolveByClientType(clientType)
      return policy.status && policy.requireMfa
    } catch (error) {
      // 策略读取失败 → 保持基线（不额外放宽，也不因策略服务抖动拒绝全部请求）
      this.logger.warn(
        `Failed to resolve client policy for ${clientType}, using MFA baseline: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return false
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    // P1: MFA free decorator
    const mfaFree = this.reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorMFAKey, [
      context.getHandler(),
      context.getClass(),
    ])
    if (mfaFree) {
      this.logger.debug('MFA check bypassed for MFA-free endpoint')
      return true
    }

    // P3: skip for unauthenticated users
    const user = request.user
    if (!user) {
      this.logger.debug('MFA check skipped: user not found in request')
      return true
    }

    // P4: skip for visitor role
    //
    // P1-7（2026-12-11）：端级策略 `require_mfa=true` 时取消 visitor 豁免 —— 该端要求
    // 所有账号（含只读游客）都完成 MFA。`require_mfa=false`（默认）保持既有基线：
    // 非 visitor 仍按账号级 MFA（P5）判定，零回归。
    const requireMfa = await this.isMfaRequiredForClient(request)
    if (
      !requireMfa &&
      user.roleMode === WalnutAdminConstRoleMode.SWITCH &&
      user.currentRoleName === Role.VISITOR
    ) {
      this.logger.debug('MFA check skipped: visitor role')
      return true
    }

    // P5: check mfa setup status
    if (!user.mfaSetup) {
      this.logger.warn(`MFA not setup for user: ${user.userId}`)
      throw new WalnutAdminExceptionMfaRequired() // 40114
    }

    // P6: check mfa Verified status
    if (user.mfaVerified) {
      this.logger.debug(`MFA already verified in session: userId=${user.userId}`)
      return true
    }

    // P7: temp trust this device has cache
    const deviceId = getWalnutAdminCookie(request, WalnutAdminConstCookieKeys.DEVICE_ID)
    const isTempVerified = await this.cacheMfaService.getVerifiedCache(user.userId, deviceId)
    if (isTempVerified) {
      this.logger.debug(
        `MFA verified via device cache: userId=${user.userId}, deviceId=${deviceId}`,
      )
      return true
    }

    this.logger.warn(`MFA verification required: userId=${user.userId}, deviceId=${deviceId}`)
    throw new WalnutAdminExceptionMfaVerifyFailed() // 40115
  }
}
