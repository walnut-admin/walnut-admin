import type { WalnutLockService } from '@walnut-server/lock'
import type { ISignV2Config } from '@walnut-server/security/sign/sign-v2'
import type { IWalnutAdminClientType } from '@walnut/contract'
import {
  CanActivate,
  ExecutionContext,
  Inject,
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
import { AppTechCookieService } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSignVersionUnsupported,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { AuthMetricsService } from '@walnut-server/observability'
import { isSignV2RequiredPath, resolveSignV2Config } from '@walnut-server/security/sign/sign-v2'
import { AppTokenService } from '@walnut-server/token'
import { digestLogIdentifier } from '@walnut-server/utils'
import { Realm, WalnutAdminConstSignV3Mode, WalnutAdminConstSignV3Reason } from '@walnut/contract'
import { resolveGuardRequestClientType } from './client-profile'
import { resolveRequiredV2Grace } from './mfa-pending'
import { resolveSignRequestProfile } from './sign-device-source'
import { SignGuardObserver } from './sign-observability'
import { readSignGuardHeader, resolveSignBusinessPath } from './sign-request-normalizer'
import { SignTicketHelper } from './sign-ticket'
import { SignV1Verifier } from './sign-v1.verifier'
import { SignV2Verifier } from './sign-v2.verifier'
import { SignV3PreAuthVerifier } from './sign-v3-preauth.verifier'
import { SignV3Verifier } from './sign-v3.verifier'

export const WalnutAdminConstDecoratorSignFreeKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_SIGN_FREE')

export function WalnutAdminGuardSignFree() {
  return SetMetadata(WalnutAdminConstDecoratorSignFreeKey, true)
}

/**
 * 签名验证守卫（编排器）：只做策略门、版本 / 降级门控、verifier 分派、指标与失败归类；
 * 协议流水线在 `sign-v{1,2,3}*.verifier.ts`，body / ticket / crypto / 观测分别在
 * `sign-request-normalizer.ts` / `sign-ticket.ts` / `sign-crypto.ts` / `sign-observability.ts`。
 * v1 裸 64hex ±5min；v2 `v2.<kid>.<hmac>` + rawBody hash；v3 / v3-pre 见各自 verifier；
 * SEC-5 nonce 只在验签通过后 `SET NX EX`；成功挂 `req.walnutSignV2`（敏感字段不落日志）。
 * LINK: apps/docs/src/zh-CN/content/backend/modules/security.md
 */
@Injectable()
export class WalnutAdminGuardSign implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardSign.name)
  private readonly observer: SignGuardObserver
  private readonly signV1Verifier: SignV1Verifier
  private readonly signV2Verifier: SignV2Verifier
  private readonly signV3Verifier: SignV3Verifier
  private readonly signV3PreAuthVerifier: SignV3PreAuthVerifier

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cookieService: AppTechCookieService,
    private readonly cacheRsaService: AppTechCacheRsaService,
    private readonly authSessionService: AuthSessionService,
    private readonly configService: ConfigService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly tokenService: AppTokenService,
    /** 准入 PDP（K3）：Sign 的「要不要做」与 native 登录入口免签都由 policy 决策 */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /** 观测（可选）：v1/v2 与成功/拒绝原因分布；不记 path / raw / 签名 / 密钥。 */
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
    const signTicket = new SignTicketHelper(
      this.logger,
      this.cacheSignService,
      this.cookieService,
      this.lockService,
      this.tokenService,
    )
    this.signV1Verifier = new SignV1Verifier(
      this.configService,
      this.cacheSignService,
      this.cacheRsaService,
      this.authSessionService,
      signTicket,
      this.logger,
    )
    this.signV2Verifier = new SignV2Verifier(
      this.configService,
      this.cacheSignService,
      this.cacheRsaService,
      this.authSessionService,
      signTicket,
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
            // 四端统一 browser-style：策略缺失时也走同一 browser 分支（fail-closed on requireSign）。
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

    // Round6：四端统一 browser-style HMAC（X-Sign 裸 64hex + X-Timestamp + X-Nonce）。
    // 旧 native per-session signKey（mode='session'）通道已退役：即使策略对象来自旧实现，
    // 也不回落、不另走通道 —— 统一 40112 fail-closed（不消费 nonce / 不查缓存）。
    if (decision.mode === 'session') {
      this.logger.error(
        `Sign guard: legacy session signKey mode is retired, rejecting (client=${clientType})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    return this.canActivateBrowserStyle(req, clientType)
  }

  /**
   * 版本分派 + 端点保护清单：`X-Sign-Version` 缺省 / `1` → v1；`2` → v2；`3` → v3 / v3-pre；
   * 其它 → 40112。`SIGN_V2_MODE`：required（默认，全量 v2，v1 sunset）/ dual 高敏清单 required v2 /
   * observe 双读不强制 / off 仅 v1（回滚）。v1 命中 required（或默认 required 模式）→ 40112；
   * 切 v2 后不得再降级回 v1。全部拒绝门统一经 observer 写摘要日志 + 受控 reason 指标。
   */
  private async canActivateBrowserStyle(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
  ): Promise<boolean> {
    const profile = resolveSignRequestProfile(req)
    const config = this.getSignV2Config()
    const v3Mode = this.getSignV3Mode()
    const path = resolveSignBusinessPath(req, this.configService)
    const versionHeader = readSignGuardHeader(req, 'x-sign-version')
    const version = versionHeader ?? '1'
    const native = profile.native

    if (version !== '1' && version !== '2' && version !== '3') {
      this.observer.reject(req, 'unsupported_version', version, clientType, path, native)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // v3：SIGN_V3_MODE=off（含回滚后）→ 40129（服务端明确告诉客户端「v3 不可用」；
    // 与 40126 验签失败区分，唯一允许 auto 客户端重查 status 后回退 v2 的信号）。
    if (version === '3' && v3Mode === WalnutAdminConstSignV3Mode.OFF) {
      this.observer.reject(req, 'v3_disabled', version, clientType, path, native)
      throw new WalnutAdminExceptionSignVersionUnsupported({
        meta: { reason: WalnutAdminConstSignV3Reason.V3_DISABLED },
      })
    }

    if (version === '2' && config.mode === 'off') {
      this.observer.reject(req, 'v2_disabled', version, clientType, path, native)
      throw new WalnutAdminExceptionInvalidSignature()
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

    // V3R-05：required 下任何 v1 都拒绝（不再依赖 v2 模式 / 高敏清单）；非 required 仍走 v2 既有
    // `isSignV2RequiredPath` 语义（dual 高敏清单等）。
    if (
      version === '1' &&
      (v3Mode === WalnutAdminConstSignV3Mode.REQUIRED || isSignV2RequiredPath(path, config))
    ) {
      const reason =
        v3Mode === WalnutAdminConstSignV3Mode.REQUIRED
          ? 'v1_rejected_required_v3'
          : 'v1_rejected_required_v2_endpoint'
      this.observer.reject(req, reason, version, clientType, path, native)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    try {
      if (version === '1') {
        await this.signV1Verifier.verify({ req, clientType, profile, path, config })
      } else if (version === '2') {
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

  /** 当前生效的 v3 模式（缺省 / 非法 → off；`SIGN_V2_MODE=off` → 强制 off）。 */
  private getSignV3Mode() {
    const v3 = this.configService.get<{ mode?: unknown }>('app.signV3')
    const v2 = this.configService.get<{ mode?: unknown }>('app.signV2')
    return resolveSignV3Mode(v3?.mode, typeof v2?.mode === 'string' ? v2.mode : undefined)
  }

  private getSignV2Config(): ISignV2Config {
    return resolveSignV2Config(
      this.configService.get<{
        mode?: unknown
        requiredPaths?: unknown
        shadowSampleRate?: unknown
      }>('app.signV2'),
    )
  }
}
