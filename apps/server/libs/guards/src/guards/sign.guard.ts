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
import { AppTechCacheMfaService, AppTechCacheSignService } from '@walnut-server/cache'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import {
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyInvalid,
} from '@walnut-server/exceptions/business/auth'
import { AuthMetricsService } from '@walnut-server/observability'
import { digestLogIdentifier } from '@walnut-server/utils'
import { Realm, WalnutAdminConstSignV3Reason } from '@walnut/contract'
import { parseSignV3Envelope, parseSignV3PreEnvelope } from '@walnut/sign-sdk/protocol'
import { resolveGuardRequestClientType } from './client-profile'
import { resolvePendingV3PreAllowance } from './mfa-pending'
import { resolveSignRequestProfile } from './sign-device-source'
import { SignGuardObserver } from './sign-observability'
import { readSignGuardHeader, resolveSignBusinessPath } from './sign-request-normalizer'
import { SignV3PreAuthVerifier } from './sign-v3-preauth.verifier'
import { SignV3Verifier } from './sign-v3.verifier'

export const WalnutAdminConstDecoratorSignFreeKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_SIGN_FREE')

export function WalnutAdminGuardSignFree() {
  return SetMetadata(WalnutAdminConstDecoratorSignFreeKey, true)
}

/**
 * 签名验证守卫（编排器）：策略门、版本门控、verifier 分派、指标与失败归类。
 * **请求签 v3-only**（v1/v2 与 `SIGN_V3_MODE` 已删除）：`X-Sign-Version` 只接受 `3`，缺 / `2` /
 * 未知 → 40112；已认证 → v3（`sk1-`）；未登录 → v3-pre（`pk1-`）；MFA-pending 已认证请求可用
 * `pk1-` 走 v3-pre（`mfa-pending.ts` 服务端状态判定）；40129 保留枚举但不再 emit。
 * 流水线：`sign-v3*.verifier.ts` / `sign-request-normalizer.ts` / `sign-observability.ts`。
 * LINK: apps/docs/src/zh-CN/content/backend/modules/security.md
 */
@Injectable()
export class WalnutAdminGuardSign implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardSign.name)
  private readonly observer: SignGuardObserver
  private readonly signV3Verifier: SignV3Verifier
  private readonly signV3PreAuthVerifier: SignV3PreAuthVerifier

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly authSessionService: AuthSessionService,
    private readonly configService: ConfigService,
    /** 准入 PDP（K3）：Sign 的「要不要做」与 native 登录入口免签都由 policy 决策 */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /** 观测（可选）：v3 成功 / 拒绝原因分布；不记 path / raw / 签名 / 密钥。 */
    @Optional()
    private readonly authMetrics?: AuthMetricsService,
    /**
     * MFA verified cache（可选）：判定「本会话 MFA 是否已完成」的唯一服务端状态
     * （AT `mfaVerified` 实为设备信任 `isTrusted`，不能当 MFA-pending 依据）。缺失 → fail-closed。
     */
    @Optional()
    private readonly cacheMfaService?: AppTechCacheMfaService,
  ) {
    this.observer = new SignGuardObserver(this.logger, this.authMetrics)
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
      // SignFree 端点不强制签名，但 admin 仍会给已认证请求带 sk1 签名；共享响应签白名单
      // （/system/user/mfa/*）的 kResp 上下文只在 v3 验签成功时挂 → 这里对带 sk1 信封的请求
      // best-effort 验签挂上下文（失败不拒绝，不改变 SignFree 语义；见 attachResponseSignContext…）。
      await this.attachResponseSignContextForSignedFreeEndpoint(req, clientType)
      return true
    }

    return this.canActivateVersionDispatch(req, clientType)
  }

  /**
   * 版本分派（v3-only）：`X-Sign-Version` 只接受 `3`；缺失 / `2` / 未知 → 40112。
   * 已认证 → v3（`sk1-`）；未登录 → v3-pre（`pk1-`）；MFA-pending 已认证请求允许 v3-pre
   * （服务端状态判定，见 `mfa-pending.ts`）。全部拒绝门统一经 observer 写摘要日志 + 受控 reason 指标。
   */
  private async canActivateVersionDispatch(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
  ): Promise<boolean> {
    const profile = resolveSignRequestProfile(req)
    const path = resolveSignBusinessPath(req, this.configService)
    const versionHeader = readSignGuardHeader(req, 'x-sign-version')
    const native = profile.native

    // v1 / v2 已删除：缺版本 / `2` / 未知版本一律 40112（不消费 nonce）。
    if (versionHeader !== '3') {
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

    const user = req.user
    const authenticated = user !== undefined && user !== null

    try {
      if (authenticated) {
        const sign = readSignGuardHeader(req, 'x-sign')
        const preAuthEnvelope = sign === undefined ? null : parseSignV3PreEnvelope(sign)

        if (preAuthEnvelope !== null) {
          // MFA-pending 唯一例外：AT 已发但 MFA 未完成 / 未登记 sk1；服务端状态驱动、fail-closed。
          const pending = await resolvePendingV3PreAllowance({
            req,
            authSessionService: this.authSessionService,
            ...(this.cacheMfaService === undefined
              ? {}
              : { cacheMfaService: this.cacheMfaService }),
            native,
          })
          if (!pending.allow) {
            this.observer.reject(req, 'preauth_envelope_invalid', '3', clientType, path, native)
            throw new WalnutAdminExceptionSessionKeyInvalid({
              meta: {
                reason: WalnutAdminConstSignV3Reason.PREAUTH_ENVELOPE_INVALID,
                pending: pending.reason,
              },
            })
          }
          this.logger.debug(
            `Sign guard: MFA-pending v3-pre allowed (${pending.reason}) ` +
              `client=${clientType} endpoint=${digestLogIdentifier(path)}`,
          )
          await this.signV3PreAuthVerifier.verify({
            req,
            clientType,
            profile,
            path,
            authenticatedPending: {
              userId: user.userId,
              sid: typeof user.sid === 'string' ? user.sid.toLowerCase() : '',
            },
          })
        } else {
          await this.signV3Verifier.verify({ req, clientType, profile, path })
        }
      } else {
        await this.signV3PreAuthVerifier.verify({ req, clientType, profile, path })
      }
      this.observer.recordSuccess('3', clientType)
      return true
    } catch (error) {
      this.observer.recordFailure(req, error, '3', clientType, path, native)
      throw error
    }
  }

  /**
   * SignFree 端点上的已签名请求 best-effort 验签：只为挂响应签上下文（`walnutSignV2`），不产生拒绝；
   * 仅「已认证 + X-Sign-Version:3 + sk1 信封」尝试，其余 / 失败静默（原 SignFree 行为不变）。
   * 共享响应签白名单含 `/system/user/mfa/*`，kResp 材料来自 v3 验签上下文 → 不验就签不出响应（40099）。
   */
  private async attachResponseSignContextForSignedFreeEndpoint(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
  ): Promise<void> {
    // 未登录（v3-pre）或 MFA-pending pk1 信封没有 sessionKey → 本来也无法签 kResp，直接跳过。
    if (req.user === undefined || req.user === null) return
    if (readSignGuardHeader(req, 'x-sign-version') !== '3') return
    const sign = readSignGuardHeader(req, 'x-sign')
    if (sign === undefined || parseSignV3Envelope(sign) === null) return

    try {
      await this.signV3Verifier.verify({
        req,
        clientType,
        profile: resolveSignRequestProfile(req),
        path: resolveSignBusinessPath(req, this.configService),
      })
    } catch (error) {
      // SignFree：签名无效 / 过期 / 重放都不得拒绝；未挂上下文 → 响应不签（若客户端签了名，
      // 它自己会按白名单 fail-closed 40099，安全语义不被放宽）。
      this.logger.debug(
        `Sign guard: SignFree endpoint signed request not attached ` +
          `(${error instanceof Error ? error.name : 'error'})`,
      )
    }
  }
}
