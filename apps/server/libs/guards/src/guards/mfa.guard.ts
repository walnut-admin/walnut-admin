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
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionMfaRequired,
  WalnutAdminExceptionMfaVerifyFailed,
} from '@walnut-server/exceptions/business/auth'
import { isBrowserClientType, Realm, Role } from '@walnut/contract'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../authorization/authorization.port'
import { getWalnutAdminAuthContextMemo } from '../context/auth-context.memo'
import { resolveGuardRequestClientType } from './client-profile'

export const WalnutAdminConstDecoratorMFAKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_MFA_FREE')

export function WalnutAdminGuardMFAFree() {
  return SetMetadata(WalnutAdminConstDecoratorMFAKey, true)
}

@Injectable()
export class WalnutAdminGuardMFA implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardMFA.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheMfaService: AppTechCacheMfaService,
    /** 准入 PDP（K3）：require_mfa 与 visitor 豁免的「要不要做」都由 policy 决策 */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /**
     * visitor 判定必须用 **effective 角色集合**（与 permission/role guard 同口径，
     * 由 `AuthContextMemo` 单次计算）。`@Optional` 只为单测/最小上下文；生产组合根
     * 必定有绑定。端口缺失 / 失败 → **不豁免**（fail-closed，不回落 AT 快照）。
     */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {}

  /**
   * 取 effective 角色集合（memo 单次计算）。
   * memo 创建失败 / provider 失败 → `null`（调用方 fail-closed：不豁免）。
   * **禁止**回落 `request.user` 的 AT 快照：SWITCH/COMBINE 提权面正是靠这个回退被打开的。
   */
  private async resolveEffectiveRoleNames(
    request: IWalnutAdminExpressRequest,
  ): Promise<readonly string[] | null> {
    const memo = getWalnutAdminAuthContextMemo(request, this.authorizationProvider)

    if (memo === null) {
      return null
    }

    try {
      return await memo.getEffectiveRoleNames()
    } catch (error) {
      this.logger.warn(
        `Failed to resolve effective role set for MFA visitor exemption, enforcing MFA: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return null
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    // MFA free decorator
    const mfaFree = this.reflector.getAllAndOverride<boolean>(WalnutAdminConstDecoratorMFAKey, [
      context.getHandler(),
      context.getClass(),
    ])
    if (mfaFree) {
      this.logger.debug('MFA check bypassed for MFA-free endpoint')
      return true
    }

    // skip for unauthenticated users
    const user = request.user
    if (!user) {
      this.logger.debug('MFA check skipped: user not found in request')
      return true
    }

    // effective 角色集合只在这里取一次（memo）；失败 → null → 不豁免。
    const effectiveRoleNames = await this.resolveEffectiveRoleNames(request)

    // MFA 义务由 policy 按 **账号 realm** 决策（K7b）；未装配时读 `request.user.realm`
    // （旧 AT 无 realm 按 admin fail-closed）：admin 固定 requireMfa=true、visitor 不豁免；
    // app 保持基线（native 无因子通道，requireMfa=false 不误伤）。
    const clientType = resolveGuardRequestClientType(request)
    const realm = user.realm === Realm.APP ? Realm.APP : Realm.ADMIN
    const adminRealm = realm === Realm.ADMIN
    const decision =
      this.authPolicyService === undefined
        ? {
            requireMfa: adminRealm,
            visitorExempt:
              !adminRealm &&
              effectiveRoleNames !== null &&
              effectiveRoleNames.length > 0 &&
              effectiveRoleNames.every((roleName) => roleName === Role.VISITOR),
            source: 'policy-failure' as const,
            reason: 'policy_read_failed' as const,
          }
        : await this.authPolicyService.evaluateMfa({
            subject: { realm, clientType },
            effectiveRoleNames,
            endpoint: { mfaFree: false },
          })

    const requireMfa = decision.requireMfa

    if (decision.visitorExempt) {
      this.logger.debug('MFA check skipped: visitor role (effective set is visitor-only)')
      return true
    }

    // check mfa setup status
    if (!user.mfaSetup) {
      /**
       * 原生端（miniapp / mobile-app）在小程序上没有 MFA 因子通道（Batch A 不提供
       * TOTP / WebAuthn / 短信 step-up）。端策略 `require_mfa=false`（默认）时，
       * **未配置 MFA** 的 app 用户放行；已配置 MFA 的账号仍走账号级基线（下方
       * mfaVerified 校验），与计划 §4.1「按账号级基线处理」一致。
       * 浏览器端与 `require_mfa=true` 的端保持原有 40114 语义（零放宽）。
       */
      // native 的「未配置 MFA 跳过」只对 **app realm** 生效：admin×miniapp 即使
      // requireMfa 因策略异常读成 false，也必须走 40114（fail-closed）。
      if (!requireMfa && realm === Realm.APP && !isBrowserClientType(clientType)) {
        this.logger.debug(`MFA not set up, skipped for app-realm native client: ${clientType}`)
        return true
      }

      this.logger.warn(`MFA not setup for user: ${user.userId}`)
      throw new WalnutAdminExceptionMfaRequired() // 40114
    }

    // check mfa Verified status
    if (user.mfaVerified) {
      this.logger.debug(`MFA already verified in session: userId=${user.userId}`)
      return true
    }

    // temp trust this device has cache
    // 设备身份走统一 helper（签名 cookie 优先、非浏览器端回落 `x-device-id`），
    // 验证记录按 sid 精确查 —— 同设备另一端会话不能共享本次 MFA 证明。
    const deviceId = getWalnutAdminDeviceId(request) ?? ''
    const isTempVerified = await this.cacheMfaService.getVerifiedCache(
      user.userId,
      deviceId,
      user.sid ?? '',
    )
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
