import type { IWalnutAdminClientType } from '@walnut/contract'
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { AuthSessionService } from '@walnut-server/auth'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import {
  AppTechCacheMfaService,
  AppTechCacheRsaService,
  AppTechCacheSignService,
} from '@walnut-server/cache'
import { resolveSignV3Mode } from '@walnut-server/const/app/sign-v3'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import {
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSignVersionUnsupported,
} from '@walnut-server/exceptions/business/auth'
import { AuthMetricsService } from '@walnut-server/observability'
import { digestLogIdentifier } from '@walnut-server/utils'
import { Realm, WalnutAdminConstSignV3Mode, WalnutAdminConstSignV3Reason } from '@walnut/contract'
import { resolveGuardRequestClientType } from './client-profile'
import { resolveRequiredV2Grace } from './mfa-pending'
import { resolveSignRequestProfile } from './sign-device-source'
import { SignGuardObserver } from './sign-observability'
import { readSignGuardHeader, resolveSignBusinessPath } from './sign-request-normalizer'
import { SignV2Verifier } from './sign-v2.verifier'
import { SignV3PreAuthVerifier } from './sign-v3-preauth.verifier'
import { SignV3Verifier } from './sign-v3.verifier'

export const WalnutAdminConstDecoratorSignFreeKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_SIGN_FREE')

export function WalnutAdminGuardSignFree() {
  return SetMetadata(WalnutAdminConstDecoratorSignFreeKey, true)
}

/**
 * 签名验证守卫（编排器）：只做策略门、版本 / v3 模式门控、verifier 分派、指标与失败归类；
 * 协议流水线在 `sign-v{2,3}*.verifier.ts`，body / crypto / 观测分别在
 * `sign-request-normalizer.ts` / `sign-crypto.ts` / `sign-observability.ts`。
 * 版本分派只接受显式 `X-Sign-Version: 2`（唯一回退版）或 `3`（v3 / v3-pre）；缺版本 / 未知版本
 * 一律 40112（v1 裸 64hex 路径、`SIGN_V2_MODE` 双读档位与旧 `SIGN_TICKET` cookie 已删除）。
 * SEC-5 nonce 只在验签通过后 `SET NX EX`；成功挂 `req.walnutSignV2`（敏感字段不落日志）。
 * LINK: apps/docs/src/zh-CN/content/backend/modules/security.md
 */
@Injectable()
export class WalnutAdminGuardSign implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardSign.name)
  private readonly observer: SignGuardObserver
  private readonly signV2Verifier: SignV2Verifier
  private readonly signV3Verifier: SignV3Verifier
  private readonly signV3PreAuthVerifier: SignV3PreAuthVerifier

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cacheRsaService: AppTechCacheRsaService,
    private readonly authSessionService: AuthSessionService,
    private readonly configService: ConfigService,
    /** 准入 PDP（K3）：Sign 的「要不要做」与 native 登录入口免签都由 policy 决策 */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /** 观测（可选）：v2 / v3 与成功 / 拒绝原因分布；不记 path / raw / 签名 / 密钥。 */
    @Optional()
    private readonly authMetrics?: AuthMetricsService,
    /**
     * MFA verified cache（可选）：`required` 下判定「本会话 MFA 是否已完成」的唯一服务端状态
     * （AT `mfaVerified` 实为设备信任 `isTrusted`，不能当 MFA-pending 依据）。缺失 → fail-closed。
     */
    @Optional()
    private readonly cacheMfaService?: AppTechCacheMfaService,
  ) {
    this.observer = new SignGuardObserver(this.logger, this.authMetrics)
    this.signV2Verifier = new SignV2Verifier(
      this.configService,
      this.cacheSignService,
      this.cacheRsaService,
      this.authSessionService,
      this.logger,
    )
    this.signV3Verifier = new SignV3Verifier(
      this.configService,
      this.authSessionService,
      this.cacheSignService,
    )
    this.signV3PreAuthVerifier = new SignV3PreAuthVerifier(
      this.configService,
      this.cacheSignService,
    )
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // return true
    const signFree = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorSignFreeKey,
      [context.getHandler(), context.getClass()],
    )

    const req = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    const nativePreAuth = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH,
      [context.getHandler(), context.getClass()],
    )

    // Sign 义务由 AuthPolicyService 决策（原 @SignFree / Postman 跳过 +
    // `@NativePreAuth` 登录入口免签；读失败不跳过）。guard 不再自己解析端策略。
    const clientType = resolveGuardRequestClientType(req)
    const hasUser = req.user !== undefined && req.user !== null

    const decision =
      this.authPolicyService === undefined
        ? {
            requireSign: signFree !== true && req.isPostman !== true,
            // 四端统一 browser-style：策略缺失时也走同一版本分派（fail-closed on requireSign）。
            mode: 'anonymous' as const,
            source: 'policy-failure' as const,
            reason: 'policy_read_failed' as const,
          }
        : await this.authPolicyService.evaluateSign({
            stage: hasUser ? 'post-auth' : 'pre-auth',
            subject: hasUser
              ? {
                  realm: req.user?.realm === Realm.APP ? Realm.APP : Realm.ADMIN,
                  clientType,
                }
              : null,
            declaration: req.auth?.declaration ?? null,
            endpoint: { signFree: signFree === true, nativePreAuth: nativePreAuth === true },
            isPostman: req.isPostman === true,
          })

    if (!decision.requireSign) {
      this.logger.debug(`Sign guard: skipped (${decision.source}: ${decision.reason})`)
      return true
    }

    return this.canActivateVersionDispatch(req, clientType)
  }

  /**
   * 版本分派：`X-Sign-Version` 只接受 `2`（v2 回退版）或 `3`（v3 / v3-pre）；缺版本 / 未知版本 → 40112。
   * `SIGN_V3_MODE=off` 下的 v3 → 40129（唯一允许 auto 客户端回退 v2 的信号）；`required` 下已认证 v2
   * 走 V3R-01 服务端状态宽限（否则 40125），匿名 v2 → 40125 `preauth_key_required`。
   * 全部拒绝门统一经 observer 写摘要日志 + 受控 reason 指标。
   */
  private async canActivateVersionDispatch(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
  ): Promise<boolean> {
    const profile = resolveSignRequestProfile(req)
    const v3Mode = this.getSignV3Mode()
    const path = resolveSignBusinessPath(req, this.configService)
    const versionHeader = readSignGuardHeader(req, 'x-sign-version')
    const native = profile.native

    // v1 已删除：没有「缺省 = v1」的回退；缺版本与未知版本同样 40112。
    if (versionHeader !== '2' && versionHeader !== '3') {
      this.observer.reject(
        req,
        'unsupported_version',
        versionHeader ?? 'missing',
        clientType,
        path,
        native,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }
    const version = versionHeader

    // v3：SIGN_V3_MODE=off（含回滚后）→ 40129（与 40126 验签失败区分）。
    if (version === '3' && v3Mode === WalnutAdminConstSignV3Mode.OFF) {
      this.observer.reject(req, 'v3_disabled', version, clientType, path, native)
      throw new WalnutAdminExceptionSignVersionUnsupported({
        meta: { reason: WalnutAdminConstSignV3Reason.V3_DISABLED },
      })
    }

    // 防降级：required 下已认证 v2 → 40125。唯一宽限必须由**服务端状态**判定（V3R-01）：
    // 本会话尚无 sk1（state==='none'）+ fresh-login 5min 内 + 本会话 MFA 未完成（verified cache 未命中）；
    // 不看 AT `mfaVerified`（其语义是设备信任 isTrusted）。LINK: v3-pre-auth-design.md §5.6
    if (
      version === '2' &&
      req.user !== undefined &&
      req.user !== null &&
      v3Mode === WalnutAdminConstSignV3Mode.REQUIRED
    ) {
      const grace = await resolveRequiredV2Grace({
        req,
        authSessionService: this.authSessionService,
        cacheMfaService: this.cacheMfaService,
      })
      if (!grace.allow) {
        this.observer.reject(req, 'v3_required', version, clientType, path, native)
        throw new WalnutAdminExceptionSessionKeyRequired({
          meta: { reason: WalnutAdminConstSignV3Reason.V3_REQUIRED, graceReason: grace.reason },
        })
      }
      this.logger.debug(
        `Sign guard: required v2 grace allowed (${grace.reason}) client=${clientType} endpoint=${digestLogIdentifier(path)}`,
      )
    }

    // pre-auth B2（required）：未登录匿名 v2 → 40125 `preauth_key_required`，新客户端应改用 v3-pre
    // （`pk1-` + deviceId canonical）；off / observe / prefer 下匿名 v2 仍照旧可用。
    if (
      version === '2' &&
      (req.user === undefined || req.user === null) &&
      v3Mode === WalnutAdminConstSignV3Mode.REQUIRED
    ) {
      this.observer.reject(req, 'preauth_key_required', version, clientType, path, native)
      throw new WalnutAdminExceptionSessionKeyRequired({
        meta: { reason: WalnutAdminConstSignV3Reason.PREAUTH_KEY_REQUIRED },
      })
    }

    try {
      if (version === '2') {
        await this.signV2Verifier.verify({ req, clientType, profile, path })
      } else if (req.user !== undefined && req.user !== null) {
        await this.signV3Verifier.verify({ req, clientType, profile, path })
      } else {
        await this.signV3PreAuthVerifier.verify({ req, clientType, profile, path })
      }
      this.observer.recordSuccess(version, clientType)
      return true
    } catch (error) {
      this.observer.recordFailure(req, error, version, clientType, path, native)
      throw error
    }
  }

  /** 当前生效的 v3 模式（缺省 / 非法 → off；`SIGN_V2_MODE` 已删除，无强制 off 联动）。 */
  private getSignV3Mode() {
    const v3 = this.configService.get<{ mode?: unknown }>('app.signV3')
    return resolveSignV3Mode(v3?.mode)
  }
}
