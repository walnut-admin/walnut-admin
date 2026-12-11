import type { IWalnutAdminClientType } from '@walnut/contract'
import type { IWalnutAdminAuthorizationProvider } from '../authorization/authorization.port'
import {
  CanActivate,
  ExecutionContext,
  Inject,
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
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'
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
    /**
     * P1（安全复审）：visitor 判定必须用 **effectiveRoleMode**（与 permission/role guard
     * 同口径）。`@Optional` 只为单测/最小上下文；生产组合根必定有绑定。
     * 端口缺失时回退 request.user 行值（旧行为）；端口异常时 **不跳过 MFA**（fail-closed）。
     */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {}

  /**
   * 当前请求的**有效角色集合**是否只有 visitor（访客只读身份）。
   *
   * 旧实现只看 AT/行值（`request.user.roleMode`）：GLOBAL=COMBINE 下 junction 含
   * visitor+admin、currentRole=visitor 的用户会被 MFA 跳过，而 permission/role guard
   * 已按 effective COMBINE 合并全部角色 —— 形成 step-up 绕过。
   *
   * 新判据（2026-12-11）：effective 集合必须**恰好只有 visitor**：
   * - SWITCH + current=visitor ⇒ 集合 [visitor] ⇒ 跳过（访客只读）；
   * - COMBINE + junction 含 visitor+admin ⇒ 集合含 admin ⇒ 不跳过；
   * - COMBINE + junction 只有 visitor ⇒ 仍按访客只读处理。
   * 端口异常时 **不跳过 MFA**（fail-closed）。
   */
  private async isEffectiveVisitor(user: IWalnutAdminAccessTokenPayload): Promise<boolean> {
    if (this.authorizationProvider !== undefined) {
      try {
        const snapshot = await this.authorizationProvider.getRoles(user.userId, user.realm, user.ct)
        return (
          snapshot.roleNames.length > 0 &&
          snapshot.roleNames.every((roleName) => roleName === Role.VISITOR)
        )
      } catch (error) {
        // 无法判定 effective 时不得跳过 MFA（跳过多因子验证是放宽，不是收紧）
        this.logger.warn(
          `Failed to resolve effective role for MFA visitor exemption, enforcing MFA: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        return false
      }
    }

    // 最小上下文（单测/无端口）：保持旧的口径
    return (
      user.roleMode === WalnutAdminConstRoleMode.SWITCH && user.currentRoleName === Role.VISITOR
    )
  }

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

    // P4: skip for visitor role（effective 视角；见 isEffectiveVisitor）
    //
    // P1-7（2026-12-11）：端级策略 `require_mfa=true` 时取消 visitor 豁免 —— 该端要求
    // 所有账号（含只读游客）都完成 MFA。`require_mfa=false`（默认）保持既有基线：
    // 非 visitor 仍按账号级 MFA（P5）判定，零回归。
    const requireMfa = await this.isMfaRequiredForClient(request)
    if (!requireMfa && (await this.isEffectiveVisitor(user))) {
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
