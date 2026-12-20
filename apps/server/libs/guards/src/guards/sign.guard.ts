import type { WalnutLockService } from '@walnut-server/lock'
import type {
  ISignV2Config,
  IWalnutSignV2RequestContext,
} from '@walnut-server/security/sign/sign-v2'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { ISignRequestProfile } from './sign-device-source'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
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
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { AppTechCookieService, getWalnutAdminCookieString } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSignVersionUnsupported,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { AuthMetricsService } from '@walnut-server/observability'
import {
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
  isSignV2RequiredPath,
  resolveSignV2Config,
} from '@walnut-server/security/sign/sign-v2'
import { AppTokenService } from '@walnut-server/token'
import { digestLogIdentifier } from '@walnut-server/utils'
import { Realm, WalnutAdminConstSignV3Mode, WalnutAdminConstSignV3Reason } from '@walnut/contract'
import { resolveSignV3Mode } from '@walnut-server/const/app/sign-v3'
import { parseSignV3Envelope, parseSignV3PreEnvelope } from '@walnut/sign-sdk/protocol'
import {
  buildSignRaw,
  buildSignV2Raw,
  MINIAPP_SIGN_UA,
  normalizeSignV2ContentType,
  parseSignV2Envelope,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_PAST_SKEW_MS,
  signV2EpochsForVerification,
  splitPathAndQuery,
  stripApiPrefix,
} from '@walnut/utils/sign-raw'
import isNil from 'lodash/isNil.js'
import { resolveGuardRequestClientType } from './client-profile'
import { resolveV2RequiredGrace } from './mfa-pending'
import { resolveSignDeviceSource, resolveSignRequestProfile } from './sign-device-source'
import { SignV3PreAuthVerifier } from './sign-v3-preauth.verifier'
import type { IWalnutSignV3PreAuthContext } from './sign-v3-preauth.verifier'
import { SignV3Verifier } from './sign-v3.verifier'
import type { IWalnutSignV3RequestSignContext } from './sign-v3.verifier'

export const WalnutAdminConstDecoratorSignFreeKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_SIGN_FREE')

export function WalnutAdminGuardSignFree() {
  return SetMetadata(WalnutAdminConstDecoratorSignFreeKey, true)
}

/**
 * 给异常打上受控的 Sign 指标原因（只用于观测分类；异常类型 / HTTP 码不变）。
 * 例：v1 越窗与 v2 越窗都抛 40112 / 40113 的历史语义不同，缺 aesKey 也抛 40113，
 * 仅凭异常类无法准确区分 `expired_or_time_window` 与 `missing_signing_material`。
 */
const signFailureReasons = new WeakMap<object, string>()

function tagSignFailure<T extends Error>(error: T, reason: string): T {
  signFailureReasons.set(error, reason)
  return error
}

type WalnutAdminSignV2ExpressRequest = IWalnutAdminExpressRequest & {
  rawBody?: Buffer
  walnutSignV2?: IWalnutSignV2RequestContext | IWalnutSignV3RequestSignContext
  walnutSignV3Pre?: IWalnutSignV3PreAuthContext
}

/**
 * 签名验证守卫：v1 短双读 + v2 显式版本分派（不静默降级）。
 * - v1：裸 64hex；±5min（越窗 40112）；nonce TTL 660s；旧 signKey 头 40112。
 * - v2：`X-Sign-Version: 2` + `v2.<kid>.<hmac>`；长度前缀 canonical + rawBody SHA-256；只收 JSON /
 *   空 body；kid ∈ current/previous；HKDF req:epoch / anon:req:epoch；past 120s / future 60s（40113）；
 *   nonce `...:V2:<kid>:<nonce>` TTL 240s。
 * - `SIGN_V2_MODE`：默认 `required`（Round8 v1 sunset；全量仅 v2，v1 40112）；`dual|observe|off` 仅显式回滚/兼容；`SIGN_V2_REQUIRED_PATHS` 仅 dual 生效。
 * - SEC-5：nonce 只在验签通过后 `SET NX EX`（失败签名 / 越窗 / 错票 / 缺 aesKey 不写）；并发同 nonce +
 *   有效签名仍只一路成功；成功挂 `req.walnutSignV2`（敏感字段不落日志，日志只打 version/kid/端/端点/摘要）。
 */
@Injectable()
export class WalnutAdminGuardSign implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardSign.name)
  private readonly signV3Verifier: SignV3Verifier
  private readonly signV3PreAuthVerifier: SignV3PreAuthVerifier

  // v1 时间戳容差（毫秒）
  private readonly TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000 // 5 分钟

  // Nonce 格式正则（32 位十六进制）
  private readonly NONCE_REGEX = /^[0-9a-f]{32}$/i

  // v1 browser-style 签名格式（64 位十六进制；非此形态一律 40112，含旧 native v1 信封）
  private readonly SIGNATURE_HEX_REGEX = /^[0-9a-f]{64}$/i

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
   * 版本分派 + 端点保护清单：`X-Sign-Version` 缺省 / `1` → v1；`2` → v2；其它 → 40112。
   * `SIGN_V2_MODE`：required（默认，全量 v2，v1 sunset）/ dual 高敏清单 required v2 /
   * observe 双读不强制 / off 仅 v1（回滚）。v1 命中 required（或默认 required 模式）→ 40112；
   * 切 v2 后不得再降级回 v1。
   */
  private async canActivateBrowserStyle(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
  ): Promise<boolean> {
    const profile = resolveSignRequestProfile(req)
    const config = this.getSignV2Config()
    const v3Mode = this.getSignV3Mode()
    const path = this.businessPath(req)
    const versionHeader = this.readHeader(req, 'x-sign-version')
    const version = versionHeader ?? '1'

    if (version !== '1' && version !== '2' && version !== '3') {
      this.logReject(
        req,
        'unsupported_version',
        versionHeader ?? '-',
        clientType,
        path,
        profile.native,
      )
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: 'rejected',
        reason: 'unsupported_version',
      })
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // v3：SIGN_V3_MODE=off（含回滚后）→ 40129（服务端明确告诉客户端「v3 不可用」；
    // 与 40126 验签失败区分，唯一允许 auto 客户端重查 status 后回退 v2 的信号）。
    if (version === '3' && v3Mode === WalnutAdminConstSignV3Mode.OFF) {
      this.logReject(req, 'v3_disabled', version, clientType, path, profile.native)
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: 'rejected',
        reason: 'v3_disabled',
      })
      throw new WalnutAdminExceptionSignVersionUnsupported({
        meta: { reason: WalnutAdminConstSignV3Reason.V3_DISABLED },
      })
    }

    if (version === '2' && config.mode === 'off') {
      this.logReject(req, 'v2_disabled', version, clientType, path, profile.native)
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: 'rejected',
        reason: 'v2_disabled',
      })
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
      const grace = await this.resolveRequiredV2Grace(req)
      if (!grace.allow) {
        this.logReject(req, 'v3_required', version, clientType, path, profile.native)
        this.authMetrics?.recordSignRequest({
          version,
          clientType,
          result: 'rejected',
          reason: 'v3_required',
        })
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
      this.logReject(req, 'preauth_key_required', version, clientType, path, profile.native)
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: 'rejected',
        reason: 'preauth_key_required',
      })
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
      this.logReject(
        req,
        reason,
        version,
        clientType,
        path,
        profile.native,
      )
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: 'rejected',
        reason,
      })
      throw new WalnutAdminExceptionInvalidSignature()
    }

    try {
      const ok =
        version === '1'
          ? await this.verifyV1(req, clientType, profile, config)
          : version === '2'
            ? await this.verifyV2(req, clientType, profile, path)
            : req.user !== undefined && req.user !== null
              ? await this.verifyV3(req, clientType, profile, path)
              : await this.verifyV3Pre(req, clientType, profile, path)
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: ok ? 'success' : 'rejected',
        reason: ok ? 'ok' : 'unknown',
      })
      return ok
    } catch (error) {
      let reason: string
      if (version === '3') {
        // v3：受控 reason 来自异常 meta.reason（40125–40129 / 40113）；越窗统一时间窗原因。
        reason =
          this.readFailureReason(error) ??
          (error instanceof WalnutAdminExceptionExpiredSignature
            ? 'timestamp_out_of_window'
            : 'unknown')
        this.logReject(req, reason, version, clientType, path, profile.native)
      } else {
        const taggedReason = error instanceof Error ? signFailureReasons.get(error) : undefined
        reason = taggedReason ?? 'unknown'
        if (error instanceof WalnutAdminExceptionExpiredSignature) {
          reason = taggedReason ?? 'expired_or_time_window'
          this.logReject(req, 'expired_or_time_window', version, clientType, path, profile.native)
        } else if (error instanceof WalnutAdminExceptionInvalidSignature) {
          reason = taggedReason ?? 'invalid_signature'
          this.logReject(req, 'invalid_signature', version, clientType, path, profile.native)
        }
      }
      this.authMetrics?.recordSignRequest({
        version,
        clientType,
        result: 'rejected',
        reason,
      })
      throw error
    }
  }

  /** 当前生效的 v3 模式（缺省 / 非法 → off；`SIGN_V2_MODE=off` → 强制 off）。 */
  private getSignV3Mode() {
    const v3 = this.configService.get<{ mode?: unknown }>('app.signV3')
    const v2 = this.configService.get<{ mode?: unknown }>('app.signV2')
    return resolveSignV3Mode(v3?.mode, typeof v2?.mode === 'string' ? v2.mode : undefined)
  }

  /**
   * `required` 下已认证 v2 的唯一宽限判定（V3R-01）：读 `AuthSession` + 本会话 MFA verified cache。
   * 任何读取失败 / 缺字段都 fail-closed（返回 allow=false），不因异常放行 v2。
   */
  private async resolveRequiredV2Grace(
    req: IWalnutAdminExpressRequest,
  ): Promise<{ allow: boolean; reason: string }> {
    const user = req.user
    if (
      user === undefined ||
      user === null ||
      typeof user.userId !== 'string' ||
      typeof user.sid !== 'string' ||
      user.sid === ''
    ) {
      return { allow: false, reason: 'session_missing' }
    }

    const deviceResolution = resolveSignDeviceSource(req)
    if (!deviceResolution.ok) return { allow: false, reason: 'session_missing' }
    const { deviceId } = deviceResolution

    let session: Awaited<ReturnType<AuthSessionService['getAuthSessionRecord']>> = null
    try {
      session = await this.authSessionService.getAuthSessionRecord(user.userId, deviceId, user.sid)
    } catch {
      return { allow: false, reason: 'session_missing' }
    }

    let mfaVerifiedCache: boolean | null | 'unavailable' = 'unavailable'
    if (user.mfaSetup === false) {
      mfaVerifiedCache = false
    } else if (this.cacheMfaService !== undefined) {
      try {
        const verified = await this.cacheMfaService.getVerifiedCache(
          user.userId,
          deviceId,
          user.sid,
        )
        mfaVerifiedCache = verified === true
      } catch {
        mfaVerifiedCache = 'unavailable'
      }
    }

    return resolveV2RequiredGrace({
      session,
      now: Date.now(),
      mfaSetup: user.mfaSetup,
      mfaVerifiedCache,
    })
  }

  /** 从 WalnutAdmin 异常响应体读受控 `meta.reason`（仅用于 v3 指标 / 日志分类）。 */
  private readFailureReason(error: unknown): string | undefined {
    if (!(error instanceof Error)) return undefined
    const getResponse = (error as { getResponse?: () => unknown }).getResponse
    if (typeof getResponse !== 'function') return undefined
    try {
      const response = getResponse.call(error) as { meta?: { reason?: unknown } } | undefined
      return typeof response?.meta?.reason === 'string' ? response.meta.reason : undefined
    } catch {
      return undefined
    }
  }

  /** v3 验签：委托独立 `SignV3Verifier`（不把 1025 行的 guard 再撑大）。 */
  private async verifyV3(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
    profile: ISignRequestProfile,
    path: string,
  ): Promise<boolean> {
    await this.signV3Verifier.verify({ req, clientType, profile, path })
    return true
  }

  /** v3-pre 验签（未登录 / `pk1-`）：委托独立 `SignV3PreAuthVerifier`；已认证请求绝不到这里。 */
  private async verifyV3Pre(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
    profile: ISignRequestProfile,
    path: string,
  ): Promise<boolean> {
    await this.signV3PreAuthVerifier.verify({ req, clientType, profile, path })
    return true
  }

  /** 业务路径（剥离 `/{prefix}/v{version}`、无 query；与 canonical path 同口径）。 */
  private businessPath(req: IWalnutAdminExpressRequest): string {
    const APIPrefix = this.configService.get<string>('app.api.prefix')!
    const APIVersion = this.configService.get<string>('app.api.version')!
    return splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion)).path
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

  /**
   * 40112 / 40113 按版本分类的结构化摘要日志（不写 raw / 签名 / 密钥 / query 原值；
   * endpoint 只打剥离前缀后的 path）。`reason=invalid_signature` 是所有 40112 的统一归类，
   * 细分原因仍在各自 error 日志里（v2 kid / body / nonce / version 等）。
   */
  private logReject(
    req: IWalnutAdminExpressRequest,
    reason: string,
    version: string | undefined,
    clientType: IWalnutAdminClientType,
    path: string,
    native: boolean,
  ): void {
    let kid = '-'
    const sign = this.readHeader(req, 'x-sign')
    if (sign !== undefined) {
      if (version === '3') {
        const parsed = parseSignV3Envelope(sign) ?? parseSignV3PreEnvelope(sign)
        if (parsed !== null) kid = parsed.kid
      } else {
        const parsed = parseSignV2Envelope(sign)
        if (parsed !== null) kid = parsed.kid
      }
    }
    const endpoint = `${(req.method ?? 'GET').toUpperCase()} ${path === '' ? '/' : path}`
    this.logger.warn(
      `Sign guard reject: reason=${reason} version=${version ?? '1'} kid=${kid} ` +
        `client=${clientType} native=${native} endpoint=${endpoint}`,
    )
  }

  /**
   * v1 校验（Round6 语义 + Round8 SEC-5 nonce 后置）：裸 64hex `X-Sign` / ±5min / 660s nonce /
   * signTicket。nonce 只在 HMAC 比对通过后 `SET NX` 记录（失败签名不写 nonce）。
   * 不被 v2 复用；v1 失败不自动切 v2，v2 失败也不回落到这里。
   */
  private async verifyV1(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
    profile: ISignRequestProfile,
    config: ISignV2Config,
  ): Promise<boolean> {
    // 0. 旧 native signKey 通道的显式标记：native 请求带任一旧头即拒绝（不解析 / 不回落）。
    if (profile.native) {
      const legacyKeyId = this.readHeader(req, 'x-sign-key-id')
      const legacyMode = this.readHeader(req, 'x-sign-mode')

      if (legacyKeyId !== undefined || legacyMode !== undefined) {
        this.logger.error(
          `Sign guard: legacy native signKey headers are retired (client=${clientType}, ` +
            `hasKeyId=${legacyKeyId !== undefined}, hasMode=${legacyMode !== undefined})`,
        )
        throw new WalnutAdminExceptionInvalidSignature()
      }
    }

    // 1. 提取并验证必需的 Request 头（deviceId / UA / ticket 按载体解析）
    const { sign, ua, nonce, timestamp, deviceId, signTicket } = this.extractRequestMetadata(
      req,
      profile,
    )

    // 2. 验证 RSA 证书（确保已完成握手）
    await this.cacheRsaService.getRsaPubKeyCache(deviceId)

    // 3. 验证时间戳（防止重放攻击；browser 语义：非法 / 越窗统一 40112）
    this.validateTimestamp(timestamp)

    // 4. 只校验 Nonce 形态（不写缓存）：真正的原子记录延后到验签通过之后（SEC-5）。
    //    格式错误早拒，避免把明显畸形请求带进 ticket / HMAC 计算。
    this.validateNonceFormat(nonce)

    // 5. 验证 Sign Ticket（仅 cookie 载体；native 无 cookie jar，显式跳过）
    if (!profile.native) {
      await this.validateSignTicket(deviceId, signTicket, req)
    }

    // 6. 获取 AES Key（客户端握手时协商的密钥）
    const aesKey = await this.getAesKey(deviceId)

    // 7. 从 Request 中获取用户会话
    const userSession = req.user

    // 8. 生成签名原文（与客户端同一纯函数：`@walnut/utils/sign-raw`）
    const APIPrefix = this.configService.get<string>('app.api.prefix')!
    const APIVersion = this.configService.get<string>('app.api.version')!
    const { path, query } = splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion))
    const raw = buildSignRaw({
      method: req.method,
      path,
      query,
      body: req.body,
      timestamp: Number(timestamp),
      nonce,
      ua,
    })

    // 原文（含 body 中的 ticket / 口令 / PII）不入日志：只打长度 + 摘要，
    // 与下面 signature mismatch 的摘要口径一致，排障可对账且不可重放。
    this.logger.debug(
      `Sign guard: v1 raw length=${raw.length}, raw digest=${this.secretDigest(raw)} ` +
        `(client=${profile.clientType}, native=${profile.native})`,
    )

    // 9. 根据是否登录选择签名模式（四端同一路径）
    let serverSign: string
    let signMode: 'single-factor' | 'dual-factor'

    if (userSession) {
      // 【已登录】双因子模式：使用 Session Key 派生密钥
      serverSign = await this.computeDualFactorSignature(
        raw,
        userSession.userId,
        deviceId,
        userSession.sid!,
        aesKey,
      )
      signMode = 'dual-factor'
      this.logger.debug(
        `Sign guard: using dual-factor mode (user=${userSession.userId}, session=${userSession.sid}, client=${profile.clientType})`,
      )
    } else {
      // 【未登录】单因子模式：仅使用 AES Key
      serverSign = this.computeSingleFactorSignature(raw, aesKey)
      signMode = 'single-factor'
      this.logger.debug(
        `Sign guard: using single-factor mode (device=${deviceId}, client=${profile.clientType})`,
      )
    }

    // 10. 安全比对签名（防止时序攻击）
    if (!this.timingSafeCompare(sign, serverSign)) {
      // 原文（server 签名 + 完整 raw body）不入日志 —— raw 里是请求体（登录密码、
      // 验证码、PII），签名本身泄漏则 attacker 可直接重放。改打摘要：同一 raw 在两侧算出的
      // 摘要一致即可判定「原文一致但密钥不同」，排障信息不丢。
      this.logger.error(
        `Sign guard: v1 signature mismatch (${signMode})\n` +
          `  Client digest: ${this.secretDigest(sign)}\n` +
          `  Server digest: ${this.secretDigest(serverSign)}\n` +
          `  Raw length: ${raw.length}, raw digest: ${this.secretDigest(raw)}`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    this.logger.debug(
      `Sign guard: v1 signature verified (${signMode}, client=${profile.clientType})`,
    )

    // 11. 验签通过后才原子记录 nonce（`SET NX EX` 660s，SEC-5）：无效签名 / 错票 / 缺 aesKey /
    //     越窗等失败路径都不写 nonce 键；并发同 nonce 仍由 SET NX 只放行先到者，后到者 40112
    //     （重放防护不依赖「先记后验」）。ticket 本身只校验/续签、不消费，顺序与既有语义一致。
    await this.recordV1Nonce(nonce)

    // 影子采样（不阻塞、不改变放行结果）：统计 v1 流量里「若切 v2 前置条件是否就绪」，
    // 供灰度 / sunset 判断（rawBody 可用性 / JSON-only / v2 时间窗）。默认采样率 0 关闭。
    this.maybeShadowV1Readiness(req, path, profile, config)

    return true
  }

  /**
   * v2 校验（`X-Sign-Version: 2` + `v2.<kid>.<hmac>`）：
   * 时间窗 → kid 白名单 → nonce 形态（v2 命名空间仅用于最终写入）→ signTicket（browser）→
   * aesKey → 双/单因子 HKDF → 基于 rawBody 的 canonical v2 → 常量时间比对 →
   * **验签通过后**原子记录 nonce（`SET NX EX` 240s，SEC-5）→ 挂 `req.walnutSignV2`。
   */
  private async verifyV2(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
    profile: ISignRequestProfile,
    path: string,
  ): Promise<boolean> {
    const v2Req = req as WalnutAdminSignV2ExpressRequest
    const sign = this.readHeader(req, 'x-sign')
    const nonce = this.readHeader(req, 'x-nonce')
    const timestamp = this.readHeader(req, 'x-timestamp')
    const ua = profile.native ? MINIAPP_SIGN_UA : this.readHeader(req, 'user-agent')

    if (sign === undefined || nonce === undefined || timestamp === undefined || ua === undefined) {
      this.logger.error(
        `Sign guard: v2 missing required metadata (client=${clientType}, native=${profile.native}, ` +
          `hasSign=${sign !== undefined}, hasNonce=${nonce !== undefined}, ` +
          `hasTimestamp=${timestamp !== undefined}, hasUa=${ua !== undefined})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 版本头与信封形态必须一致：v2 verifier 只认 `v2.<kid>.<hmac>`（裸 hex / v1.* / 畸形 → 40112）。
    const envelope = parseSignV2Envelope(sign)
    if (envelope === null) {
      this.logger.error(
        `Sign guard: v2 X-Sign must be v2.<kid>.<hmac> envelope ` +
          `(client=${clientType}, native=${profile.native})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 旧 native signKey 头（X-Sign-Key-Id / X-Sign-Mode）不与 v2 混用：任一带上即拒（不解析 / 不回落）。
    const legacyKeyId = this.readHeader(req, 'x-sign-key-id')
    const legacyMode = this.readHeader(req, 'x-sign-mode')
    if (legacyKeyId !== undefined || legacyMode !== undefined) {
      this.logger.error(
        `Sign guard: retired signKey headers are not allowed with v2 ` +
          `(client=${clientType}, hasKeyId=${legacyKeyId !== undefined}, hasMode=${legacyMode !== undefined})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 1. 时间戳：格式错 40112；越窗 40113（仅时间窗 —— 客户端只重签一次，不丢 aesKey）。
    const ts = Number(timestamp)
    if (!Number.isFinite(ts)) {
      this.logger.error(`Sign guard: v2 invalid timestamp format (client=${clientType})`)
      throw new WalnutAdminExceptionInvalidSignature()
    }
    const now = Date.now()
    const age = now - ts
    if (age > SIGN_V2_PAST_SKEW_MS || age < -SIGN_V2_FUTURE_SKEW_MS) {
      this.logger.warn(
        `Sign guard: v2 timestamp outside window (kid=${envelope.kid}, client=${clientType}, ` +
          `age=${age}ms, allowed past=${SIGN_V2_PAST_SKEW_MS}ms future=${SIGN_V2_FUTURE_SKEW_MS}ms)`,
      )
      throw new WalnutAdminExceptionExpiredSignature()
    }

    // 2. kid / epoch 白名单：current + previous（+ 已通过时间窗的 timestamp epoch）。
    //    客户端不能自选任意 kid；跨 epoch / 错 kid → 40112。
    const allowedEpochs = signV2EpochsForVerification(now, ts)
    if (!allowedEpochs.includes(envelope.epoch)) {
      this.logger.error(
        `Sign guard: v2 kid not allowed (kid=${envelope.kid}, allowed=${allowedEpochs.join(',')}, ` +
          `client=${clientType}, native=${profile.native})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 3. nonce 格式检查（只读，不写缓存）：写入延后到验签通过之后（SEC-5），
    //    届时仍按 kid 命名空间 `V2:<kid>:<nonce>` 原子判重（同 kid 重放被拒；与 v1 / 其它 kid 隔离）。
    if (!this.NONCE_REGEX.test(nonce)) {
      this.logger.error(`Sign guard: v2 invalid nonce format (client=${clientType})`)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 4. deviceId 来源（cookie 载体只认 cookie；native 只认 AT 绑定 header）
    const deviceResolution = resolveSignDeviceSource(req)
    if (!deviceResolution.ok) {
      this.logger.error(
        `Sign guard: v2 device identity rejected ` +
          `(reason=${deviceResolution.reason}, client=${clientType}, native=${profile.native})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }
    const { deviceId } = deviceResolution

    // 5. RSA 证书（确保已完成握手）
    await this.cacheRsaService.getRsaPubKeyCache(deviceId)

    // 6. SIGN_TICKET（仅 cookie 载体；v2 不依赖它做会话绑定，但浏览器双读期保持既有语义）
    if (!profile.native) {
      const signTicket = getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.SIGN_TICKET)
      await this.validateSignTicket(deviceId, signTicket, req)
    }

    // 7. AES Key（握手协商；缺失 → 40113，与 v1 同语义）
    const aesKey = await this.getAesKey(deviceId)

    // 8. canonical v2：body hash 必须基于实际 wire 字节（rawBody）+ 归一 content-type。
    const { bodySha256Hex, contentType } = this.resolveV2Body(req, v2Req, clientType, path)
    const APIPrefix = this.configService.get<string>('app.api.prefix')!
    const APIVersion = this.configService.get<string>('app.api.version')!
    const { query } = splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion))
    const ticketId = this.readHeader(req, 'x-sign-ticket') ?? ''

    const raw = buildSignV2Raw({
      method: req.method,
      path,
      ...(query === undefined ? {} : { query }),
      ...(contentType === '' ? {} : { contentType }),
      bodySha256Hex,
      timestamp: ts,
      nonce,
      kid: envelope.kid,
      ...(ticketId === '' ? {} : { ticketId }),
      ua,
    })

    this.logger.debug(
      `Sign guard: v2 raw length=${raw.length}, raw digest=${this.secretDigest(raw)}, ` +
        `bodySha256=${bodySha256Hex.slice(0, 8)}, kid=${envelope.kid}, ` +
        `client=${profile.clientType}, native=${profile.native}`,
    )

    // 9. 双因子（已登录，req.user 存在）/ 单因子匿名（未登录）：purpose 域分离，均不回落 v1。
    let serverSign: string
    let factor: 'single-factor' | 'dual-factor'
    let sessionKeyHash: Buffer | null = null

    if (req.user) {
      factor = 'dual-factor'
      sessionKeyHash = await this.authSessionService.getAuthSessionKeyHash(
        req.user.userId,
        deviceId,
        req.user.sid!,
      )
      if (sessionKeyHash === null) {
        this.logger.error(
          `Sign guard: v2 session not found for authenticated request, rejecting ` +
            `(user=${req.user.userId}, device=${deviceId}, session=${req.user.sid})`,
        )
        throw new WalnutAdminExceptionInvalidSignature()
      }
      const key = deriveSignV2RequestKey({
        authSessionKeyHash: sessionKeyHash,
        aesKey,
        epoch: envelope.epoch,
      })
      serverSign = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
    } else {
      factor = 'single-factor'
      const key = deriveSignV2AnonymousRequestKey(aesKey, envelope.epoch)
      serverSign = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
    }

    // 10. 常量时间比对
    if (!this.timingSafeCompare(envelope.hmac, serverSign)) {
      this.logger.error(
        `Sign guard: v2 signature mismatch (${factor}, kid=${envelope.kid}, ` +
          `client=${clientType}, native=${profile.native})\n` +
          `  Client digest: ${this.secretDigest(envelope.hmac)}\n` +
          `  Server digest: ${this.secretDigest(serverSign)}\n` +
          `  Raw length: ${raw.length}, raw digest: ${this.secretDigest(raw)}`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 11. 验签通过后才原子记录 nonce（`SET NX EX` 240s，kid 命名空间，SEC-5）：
    //     无效签名 / 错票 / 缺 aesKey / 越窗等失败路径都不写 nonce；并发同 nonce 仍只有
    //     SET NX 先到者成功，后到者 40112（重放防护不依赖「先记后验」）。
    const recorded = await this.cacheSignService.setNonceCacheV2(envelope.kid, nonce)
    if (!recorded) {
      this.logger.error(
        `Sign guard: v2 duplicate nonce detected (kid=${envelope.kid}, client=${clientType})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 12. 验签成功：挂无敏感上下文供响应签名 / ticket / 审计；不写日志（aesKey/sessionKeyHash 是密钥材料）。
    v2Req.walnutSignV2 = {
      version: 2,
      kid: envelope.kid,
      epoch: envelope.epoch,
      factor,
      ticketId,
      aesKey,
      sessionKeyHash,
      nonce,
    }

    this.logger.debug(
      `Sign guard: v2 signature verified (kid=${envelope.kid}, factor=${factor}, ` +
        `client=${profile.clientType}, native=${profile.native})`,
    )

    return true
  }

  /**
   * v2 body：以 `req.rawBody`（Nest `rawBody: true` 在 JSON parser 前捕获的实际 wire 字节）算 hash。
   * 空 body → SHA-256(空) + content-type 空串；非空 body 必须 rawBody 可用且为 `application/json`，
   * 拿不到 rawBody 但声明了 body（content-length > 0 / chunked）→ 40112（不猜 / 不重新 stringify）。
   */
  private resolveV2Body(
    req: IWalnutAdminExpressRequest,
    v2Req: WalnutAdminSignV2ExpressRequest,
    clientType: IWalnutAdminClientType,
    path: string,
  ): { bodySha256Hex: string; contentType: string } {
    const rawBody = v2Req.rawBody
    let bodyBytes: Buffer

    if (rawBody !== undefined) {
      bodyBytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody)
    } else {
      const contentLength = Number(this.readHeader(req, 'content-length') ?? '0')
      const hasDeclaredBody =
        (Number.isFinite(contentLength) && contentLength > 0) ||
        this.readHeader(req, 'transfer-encoding') !== undefined
      if (hasDeclaredBody) {
        this.logger.error(
          `Sign guard: v2 raw body unavailable (client=${clientType}, endpoint=${digestLogIdentifier(path)}); ` +
            'refusing to hash a reconstructed body (no v1 downgrade)',
        )
        throw new WalnutAdminExceptionInvalidSignature()
      }
      bodyBytes = Buffer.alloc(0)
    }

    if (bodyBytes.length === 0) {
      return {
        bodySha256Hex: createHash('sha256').update(bodyBytes).digest('hex'),
        contentType: '',
      }
    }

    const headerContentType = this.readHeader(req, 'content-type')
    const normalized = normalizeSignV2ContentType(headerContentType)
    if (normalized !== 'application/json') {
      this.logger.error(
        `Sign guard: v2 only supports application/json bodies ` +
          `(got=${normalized === '' ? 'empty' : normalized}, client=${clientType}, endpoint=${digestLogIdentifier(path)})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    return {
      bodySha256Hex: createHash('sha256').update(bodyBytes).digest('hex'),
      contentType: 'application/json',
    }
  }

  /**
   * 影子对拍（非阻塞、可采样、默认关闭）：v1 请求通过后，若命中 `SIGN_V2_SHADOW_SAMPLE_RATE`，
   * 评估「同一请求切到 v2 的前置条件是否就绪」并记一条日志（rawBody 是否存在 / 是否 JSON /
   * 是否落在 v2 时间窗）。**不改变放行结果、不二次验签、不阻塞**；观测分支异常全吞掉。
   */
  private maybeShadowV1Readiness(
    req: IWalnutAdminExpressRequest,
    path: string,
    profile: ISignRequestProfile,
    config: ISignV2Config,
  ): void {
    if (config.shadowSampleRate <= 0) return
    if (Math.random() >= config.shadowSampleRate) return

    try {
      const v2Req = req as WalnutAdminSignV2ExpressRequest
      const ts = Number(this.readHeader(req, 'x-timestamp'))
      const now = Date.now()
      const contentLength = Number(this.readHeader(req, 'content-length') ?? '0')
      const hasDeclaredBody =
        (Number.isFinite(contentLength) && contentLength > 0) ||
        this.readHeader(req, 'transfer-encoding') !== undefined
      const rawBody = v2Req.rawBody

      let reason = 'ok'
      if (!Number.isFinite(ts)) reason = 'invalid_timestamp'
      else if (now - ts > SIGN_V2_PAST_SKEW_MS || ts - now > SIGN_V2_FUTURE_SKEW_MS)
        reason = 'timestamp_outside_v2_window'
      else if (hasDeclaredBody && rawBody === undefined) reason = 'raw_body_unavailable'
      else if (
        rawBody !== undefined &&
        rawBody.length > 0 &&
        normalizeSignV2ContentType(this.readHeader(req, 'content-type')) !== 'application/json'
      )
        reason = 'unsupported_content_type'

      this.logger.log(
        `Sign guard shadow: version=1 wouldPassV2=${reason === 'ok'} reason=${reason} ` +
          `client=${profile.clientType} native=${profile.native} ` +
          `endpoint=${(req.method ?? 'GET').toUpperCase()} ${digestLogIdentifier(path === '' ? '/' : path)}`,
      )
    } catch {
      // 影子观测永不改变主路径结论。
    }
  }

  /** 只读取字符串 header（数组取首项；空串视同缺失） */
  private readHeader(req: IWalnutAdminExpressRequest, name: string): string | undefined {
    const value = req.headers?.[name]
    if (typeof value === 'string' && value !== '') {
      return value
    }
    if (Array.isArray(value)) {
      const first = value[0]
      return typeof first === 'string' && first !== '' ? first : undefined
    }
    return undefined
  }

  /**
   * 提取请求元数据（v1）：deviceId 由 `resolveSignDeviceSource` 统一裁决（cookie 载体只认 cookie；
   * 原生只认 AT 绑定的 header）；native 的 raw UA 固定 `MINIAPP_SIGN_UA`、不读请求 UA、跳过
   * SIGN_TICKET；浏览器用请求 UA + signTicket。X-Sign 必须是 64hex（v2 信封 / 旧 v1 在此 40112）。
   */
  private extractRequestMetadata(req: IWalnutAdminExpressRequest, profile: ISignRequestProfile) {
    const sign = this.readHeader(req, 'x-sign')
    const nonce = this.readHeader(req, 'x-nonce')
    const timestamp = this.readHeader(req, 'x-timestamp')
    const ua = profile.native ? MINIAPP_SIGN_UA : this.readHeader(req, 'user-agent')
    // SIGN_TICKET 用 String 版本：cookie-parser 对签名错误的旧 cookie 返回 false 而非
    // undefined，裸取值会进「与缓存不符」分支且日志摘要先崩（update(false)）。
    // 归一成缺失后走重签；签名合法但与缓存不符仍是 40112。
    const signTicket = profile.native
      ? undefined
      : getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.SIGN_TICKET)

    const deviceResolution = resolveSignDeviceSource(req)

    if (!deviceResolution.ok) {
      this.logger.error(
        `Sign guard: device identity rejected ` +
          `(reason=${deviceResolution.reason}, client=${profile.clientType}, native=${profile.native})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    const { deviceId } = deviceResolution

    if (sign === undefined || ua === undefined || nonce === undefined || timestamp === undefined) {
      this.logger.error(
        `Sign guard: missing required metadata\n` +
          `  sign: ${sign !== undefined}\n` +
          `  ua: ${ua !== undefined}\n` +
          `  nonce: ${nonce !== undefined}\n` +
          `  timestamp: ${timestamp !== undefined}\n` +
          `  deviceId: ${deviceId !== ''}`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // v1：X-Sign 必须是 64 位 hex（browser-style HMAC-SHA256）。旧 native
    // `v1.<kid>.<hmac>` 信封 / v2 信封在此格式闸即拒绝（v2 须显式 X-Sign-Version: 2）。
    if (!this.SIGNATURE_HEX_REGEX.test(sign)) {
      this.logger.error(
        `Sign guard: X-Sign is not a 64-hex v1 browser-style signature ` +
          `(client=${profile.clientType}, native=${profile.native})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    return { sign, ua, nonce, timestamp, deviceId, signTicket }
  }

  /**
   * 验证时间戳（v1）
   */
  private validateTimestamp(timestamp: string) {
    const ts = Number(timestamp)
    if (!Number.isFinite(ts)) {
      this.logger.error(`Sign guard: invalid timestamp format: ${timestamp}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    const now = Date.now()
    const diff = Math.abs(now - ts)

    if (diff > this.TIMESTAMP_TOLERANCE_MS) {
      this.logger.error(
        `Sign guard: timestamp expired\n` +
          `  Server: ${now}\n` +
          `  Client: ${ts}\n` +
          `  Diff: ${diff}ms (max: ${this.TIMESTAMP_TOLERANCE_MS}ms)`,
      )
      // v1 历史语义仍是 40112；指标 reason 单独标为越窗，避免归因成签名错误。
      throw tagSignFailure(new WalnutAdminExceptionInvalidSignature(), 'expired_or_time_window')
    }
  }

  /** v1 nonce 形态检查（32hex；只读，不写缓存 —— 记录延后到验签通过后，SEC-5）。 */
  private validateNonceFormat(nonce: string) {
    if (!this.NONCE_REGEX.test(nonce)) {
      this.logger.error(`Sign guard: invalid nonce format: ${nonce}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }
  }

  /**
   * v1 nonce 原子记录（`SET NX EX`，TTL 660s）。**只在 HMAC 比对通过后调用**（SEC-5）：
   * 无效签名不写 nonce 键；写入失败 = 该 nonce 已被消费（重放 / 并发同 nonce 的后到者）→ 40112。
   */
  private async recordV1Nonce(nonce: string) {
    const recorded = await this.cacheSignService.setNonceCache(nonce)

    if (!recorded) {
      this.logger.error(`Sign guard: duplicate nonce detected: ${nonce}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }
  }

  /**
   * 验证 Sign Ticket
   */
  private async validateSignTicket(
    deviceId: string,
    signTicket: string | undefined,
    req: IWalnutAdminExpressRequest,
  ) {
    const cachedSignTicket = await this.cacheSignService.getSignTicketCache(deviceId)

    // 缓存存在 - 快速路径(无锁)
    if (!isNil(cachedSignTicket)) {
      if (!isNil(signTicket) && signTicket !== cachedSignTicket) {
        // signTicket 是会话绑定的凭据（Cookie 值，可被直接回放），error 级日志会落盘
        // —— 同样只打摘要。
        this.logger.error(
          `Sign guard: sign ticket mismatch\n` +
            `  Cookie digest: ${this.secretDigest(signTicket)}\n` +
            `  Cache digest: ${this.secretDigest(cachedSignTicket)}`,
        )
        throw new WalnutAdminExceptionInvalidSignature()
      }

      // 续签
      await this.cacheSignService.setSignTicketCache(deviceId, cachedSignTicket)
      this.setSignTicketCookie(req, cachedSignTicket)
      return
    }

    // 缓存不存在 - 加锁路径
    await this.generateSignTicketWithLock(deviceId, req)
  }

  /**
   * 使用分布式锁生成 Sign Ticket
   */
  private async generateSignTicketWithLock(deviceId: string, req: IWalnutAdminExpressRequest) {
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:SIGN:${deviceId}`

    await this.lockService.runWithLock(lockKey, 3000, async () => {
      // 双重检查
      const doubleCheckTicket = await this.cacheSignService.getSignTicketCache(deviceId)

      if (!isNil(doubleCheckTicket)) {
        this.logger.log(`Sign ticket double cache hit: ${deviceId}`)
        this.setSignTicketCookie(req, doubleCheckTicket)
        return
      }

      // 生成新 ticket
      this.logger.log(`Generating new sign ticket: ${deviceId}`)
      const newTicket = randomBytes(16).toString('base64url')

      await this.cacheSignService.setSignTicketCache(deviceId, newTicket)
      this.setSignTicketCookie(req, newTicket)

      this.logger.log(`Sign ticket created: ${deviceId}`)
    })
  }

  /**
   * 设置 Sign Ticket Cookie
   */
  private setSignTicketCookie(req: IWalnutAdminExpressRequest, ticket: string) {
    this.cookieService.setResponseCookie(req, [
      {
        key: WalnutAdminConstCookieKeys.SIGN_TICKET,
        value: ticket,
        options: { maxAge: this.tokenService.getAccessTokenExpireSeconds() * 1000 },
      },
    ])
  }

  /**
   * 获取 AES Key
   */
  private async getAesKey(deviceId: string): Promise<string> {
    const aesKey = await this.cacheSignService.getAesKeyCache(deviceId)

    if (isNil(aesKey)) {
      this.logger.error(`Sign guard: AES key not found for device=${deviceId}`)
      throw tagSignFailure(new WalnutAdminExceptionExpiredSignature(), 'missing_signing_material')
    }

    // aesKey 是握手协商的会话密钥（HMAC 的 key），任何长度前缀都不该入日志；
    // 打长度即可区分「拿到了空值 / 拿到了完整密钥」。
    this.logger.debug(`Sign guard: aesKey length => ${aesKey.length}`)
    return aesKey
  }

  /**
   * 计算单因子签名（v1 未登录模式）公式：HMAC-SHA256(raw, aesKey)
   * @param raw 签名原文
   * @param aesKey 设备握手时协商的 AES 密钥
   * @returns 签名（hex 编码）
   */
  private computeSingleFactorSignature(raw: string, aesKey: string): string {
    return createHmac('sha256', aesKey).update(raw, 'utf8').digest('hex')
  }

  /**
   * 计算双因子签名（v1 已登录）：HMAC-SHA256(raw, HKDF(sessionKeyHash, aesKey, info))。
   * 结合用户会话与设备密钥：AES key 泄露也无法伪造其他用户签名，且支持按用户吊销。
   */
  private async computeDualFactorSignature(
    raw: string,
    userId: string,
    deviceId: string,
    sessionId: string,
    aesKey: string,
  ): Promise<string> {
    // 1. 派生基于 Session Key 的签名密钥
    const derivedSignKey = await this.authSessionService.deriveApiSignKey(
      userId,
      deviceId,
      sessionId,
      aesKey,
    )

    if (!derivedSignKey) {
      // req.user 存在时双因子派生失败**直接拒绝**，不再降级单因子。
      // 降级曾让「正确签名的伪造 AT + 设备 aesKey + 显式单因子签名」绕过会话绑定
      // （会话吊销对自选签名模式的客户端不设防）；未登录请求仍走单因子（登录/握手端点）。
      this.logger.error(
        `Sign guard: session not found for authenticated request, rejecting ` +
          `(user=${userId}, device=${deviceId}, session=${sessionId})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 2. 使用派生密钥计算 HMAC
    return createHmac('sha256', Buffer.from(new Uint8Array(derivedSignKey)))
      .update(raw, 'utf8')
      .digest('hex')
  }

  /**
   * 日志用摘要（sha256 前 8 个十六进制字符）
   * 签名 / 签名原文（含请求体）不得入日志。摘要足以支撑排障判断
   * （「两侧算的是不是同一份原文」「客户端送来的签名有没有变」），但无法反推原文或密钥。
   */
  private secretDigest(value: string) {
    return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8)
  }

  /**
   * 安全比对签名（防止时序攻击）
   */
  private timingSafeCompare(clientSign: string, serverSign: string): boolean {
    if (clientSign.length !== serverSign.length) {
      return false
    }

    try {
      return timingSafeEqual(Buffer.from(clientSign, 'hex'), Buffer.from(serverSign, 'hex'))
    } catch {
      return false
    }
  }
}
