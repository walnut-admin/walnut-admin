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
    /** 准入 PDP（K3）：端策略 + 角色 require_mfa 的「要不要做」都由 policy 决策 */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /**
     * MFA 义务的角色属性（`requiresMfa` = 全部启用绑定角色任一 require_mfa）必须来自
     * **effective 快照**（与 permission/role guard 同源，由 `AuthContextMemo` 单次计算）。
     * `@Optional` 只为单测/最小上下文；生产组合根必定有绑定。端口缺失 / 失败 → 传 null
     * 由 policy **fail-closed 要求 MFA**（不回落 AT 快照，也防 SWITCH 切到低权角色绕过）。
     */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {}

  /**
   * 取角色 MFA 义务（memo 单次计算）：全部启用绑定角色任一 `require_mfa=true`。
   * memo 创建失败 / provider 失败 → `null`（调用方 fail-closed：要求 MFA）。
   * **禁止**回落 `request.user` 的 AT 快照：SWITCH/COMBINE 提权面正是靠这个回退被打开的。
   */
  private async resolveRequiresMfa(request: IWalnutAdminExpressRequest): Promise<boolean | null> {
    const memo = getWalnutAdminAuthContextMemo(request, this.authorizationProvider)

    if (memo === null) {
      return null
    }

    try {
      return (await memo.getRoles()).requiresMfa
    } catch (error) {
      this.logger.warn(
        `Failed to resolve role MFA obligation, enforcing MFA: ${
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

    // 角色 MFA 义务只在这里取一次（memo，取全部启用绑定角色，不看 SWITCH 收窄）；
    // 失败 → null → policy 按 fail-closed 要求 MFA。
    const roleRequiresMfa = await this.resolveRequiresMfa(request)

    // MFA 义务由 policy 按 **端策略 + 角色 require_mfa** 决策。未装配 AuthPolicyService 时
    // 一律 fail-closed（要求 MFA + setup）。
    const clientType = resolveGuardRequestClientType(request)
    const decision =
      this.authPolicyService === undefined
        ? {
            requireMfa: true,
            requireMfaSetup: true,
          }
        : await this.authPolicyService.evaluateMfa({
            subject: { clientType },
            roleRequiresMfa,
            endpoint: { mfaFree: false },
          })

    // 先判绑定：requireMfaSetup=true 时即使不要求每次会话验证，未绑定仍必须 40114 引导首绑；
    // requireMfa=false 且 requireMfaSetup=false 才完全零义务。
    if (!user.mfaSetup) {
      if (!decision.requireMfaSetup) {
        this.logger.debug(`MFA not set up, skipped by policy for client: ${clientType}`)
        return true
      }

      this.logger.warn(`MFA not setup for user: ${user.userId}`)
      throw new WalnutAdminExceptionMfaRequired() // 40114
    }

    // 已绑定但策略不要求 MFA（require_mfa=false，含仅 requireMfaSetup 的场景）：跳过每次会话验证。
    if (!decision.requireMfa) {
      this.logger.debug(`MFA verification skipped by policy for client: ${clientType}`)
      return true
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
