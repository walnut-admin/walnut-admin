import type { ConfigService } from '@nestjs/config'
import type { AuthSessionService } from '@walnut-server/auth'
import type { AppTechCacheRsaService, AppTechCacheSignService } from '@walnut-server/cache'
import type { Buffer } from 'node:buffer'
import type { ISignRequestProfile } from './sign-device-source'
import type { ISignV1VerifyInput } from './sign-shared-types'
import type { SignTicketHelper } from './sign-ticket'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookieString } from '@walnut-server/cookie'
import { WalnutAdminExceptionInvalidSignature } from '@walnut-server/exceptions/business/auth'
import { digestLogIdentifier } from '@walnut-server/utils'
import {
  buildSignRaw,
  MINIAPP_SIGN_UA,
  normalizeSignV2ContentType,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_PAST_SKEW_MS,
} from '@walnut/utils/sign-raw'
import {
  computeDualFactorSignature,
  computeSingleFactorSignature,
  getAesKey,
  secretDigest,
  timingSafeCompare,
} from './sign-crypto'
import { resolveSignDeviceSource } from './sign-device-source'
import { tagSignFailure } from './sign-observability'
import {
  isSignGuardNonce,
  parseSignGuardTimestamp,
  readSignGuardHeader,
  resolveSignRequestTarget,
} from './sign-request-normalizer'

// v1 时间戳容差（毫秒）
const TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000 // 5 分钟

// v1 browser-style 签名格式（64 位十六进制；非此形态一律 40112，含旧 native v1 信封）
const SIGNATURE_HEX_REGEX = /^[0-9a-f]{64}$/i

/**
 * v1 验签器（Round6 语义 + Round8 SEC-5 nonce 后置）：裸 64hex `X-Sign` / ±5min / 660s nonce /
 * signTicket。nonce 只在 HMAC 比对通过后 `SET NX` 记录（失败签名不写 nonce）。
 * 不被 v2 复用；v1 失败不自动切 v2，v2 失败也不回落到这里。只做协议校验与上下文 / 指标
 * 标记，不动策略门控、不写 sign 指标（由 guard 的 observer 统一记录）。
 */
export class SignV1Verifier {
  constructor(
    private readonly configService: ConfigService,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cacheRsaService: AppTechCacheRsaService,
    private readonly authSessionService: AuthSessionService,
    private readonly signTicket: SignTicketHelper,
    private readonly logger: Logger,
  ) {}

  async verify(input: ISignV1VerifyInput): Promise<void> {
    const { req, clientType, profile, path, config } = input

    // 0. 旧 native signKey 通道的显式标记：native 请求带任一旧头即拒绝（不解析 / 不回落）。
    if (profile.native) {
      const legacyKeyId = readSignGuardHeader(req, 'x-sign-key-id')
      const legacyMode = readSignGuardHeader(req, 'x-sign-mode')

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
      await this.signTicket.validate(deviceId, signTicket, req)
    }

    // 6. 获取 AES Key（客户端握手时协商的密钥）
    const aesKey = await getAesKey(this.cacheSignService, deviceId, this.logger)

    // 7. 从 Request 中获取用户会话
    const userSession = req.user

    // 8. 生成签名原文（与客户端同一纯函数：`@walnut/utils/sign-raw`）
    const { query } = resolveSignRequestTarget(req, this.configService)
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
      `Sign guard: v1 raw length=${raw.length}, raw digest=${secretDigest(raw)} ` +
        `(client=${profile.clientType}, native=${profile.native})`,
    )

    // 9. 根据是否登录选择签名模式（四端同一路径）
    let serverSign: string
    let signMode: 'single-factor' | 'dual-factor'

    if (userSession) {
      // 【已登录】双因子模式：使用 Session Key 派生密钥
      serverSign = await computeDualFactorSignature(this.authSessionService, this.logger, {
        raw,
        userId: userSession.userId,
        deviceId,
        sessionId: userSession.sid!,
        aesKey,
      })
      signMode = 'dual-factor'
      this.logger.debug(
        `Sign guard: using dual-factor mode (user=${userSession.userId}, session=${userSession.sid}, client=${profile.clientType})`,
      )
    } else {
      // 【未登录】单因子模式：仅使用 AES Key
      serverSign = computeSingleFactorSignature(raw, aesKey)
      signMode = 'single-factor'
      this.logger.debug(
        `Sign guard: using single-factor mode (device=${deviceId}, client=${profile.clientType})`,
      )
    }

    // 10. 安全比对签名（防止时序攻击）
    if (!timingSafeCompare(sign, serverSign)) {
      // 原文（server 签名 + 完整 raw body）不入日志 —— raw 里是请求体（登录密码、
      // 验证码、PII），签名本身泄漏则 attacker 可直接重放。改打摘要：同一 raw 在两侧算出的
      // 摘要一致即可判定「原文一致但密钥不同」，排障信息不丢。
      this.logger.error(
        `Sign guard: v1 signature mismatch (${signMode})\n` +
          `  Client digest: ${secretDigest(sign)}\n` +
          `  Server digest: ${secretDigest(serverSign)}\n` +
          `  Raw length: ${raw.length}, raw digest: ${secretDigest(raw)}`,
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
  }

  /**
   * 提取请求元数据（v1）：deviceId 由 `resolveSignDeviceSource` 统一裁决（cookie 载体只认 cookie；
   * 原生只认 AT 绑定的 header）；native 的 raw UA 固定 `MINIAPP_SIGN_UA`、不读请求 UA、跳过
   * SIGN_TICKET；浏览器用请求 UA + signTicket。X-Sign 必须是 64hex（v2 信封 / 旧 v1 在此 40112）。
   */
  private extractRequestMetadata(req: IWalnutAdminExpressRequest, profile: ISignRequestProfile) {
    const sign = readSignGuardHeader(req, 'x-sign')
    const nonce = readSignGuardHeader(req, 'x-nonce')
    const timestamp = readSignGuardHeader(req, 'x-timestamp')
    const ua = profile.native ? MINIAPP_SIGN_UA : readSignGuardHeader(req, 'user-agent')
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
    if (!SIGNATURE_HEX_REGEX.test(sign)) {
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
  private validateTimestamp(timestamp: string): void {
    const ts = parseSignGuardTimestamp(timestamp)
    if (ts === null) {
      this.logger.error(`Sign guard: invalid timestamp format: ${timestamp}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    const now = Date.now()
    const diff = Math.abs(now - ts)

    if (diff > TIMESTAMP_TOLERANCE_MS) {
      this.logger.error(
        `Sign guard: timestamp expired\n` +
          `  Server: ${now}\n` +
          `  Client: ${ts}\n` +
          `  Diff: ${diff}ms (max: ${TIMESTAMP_TOLERANCE_MS}ms)`,
      )
      // v1 历史语义仍是 40112；指标 reason 单独标为越窗，避免归因成签名错误。
      throw tagSignFailure(new WalnutAdminExceptionInvalidSignature(), 'expired_or_time_window')
    }
  }

  /** v1 nonce 形态检查（32hex；只读，不写缓存 —— 记录延后到验签通过后，SEC-5）。 */
  private validateNonceFormat(nonce: string): void {
    if (!isSignGuardNonce(nonce)) {
      this.logger.error(`Sign guard: invalid nonce format: ${nonce}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }
  }

  /**
   * v1 nonce 原子记录（`SET NX EX`，TTL 660s）。**只在 HMAC 比对通过后调用**（SEC-5）：
   * 无效签名不写 nonce 键；写入失败 = 该 nonce 已被消费（重放 / 并发同 nonce 的后到者）→ 40112。
   */
  private async recordV1Nonce(nonce: string): Promise<void> {
    const recorded = await this.cacheSignService.setNonceCache(nonce)

    if (!recorded) {
      this.logger.error(`Sign guard: duplicate nonce detected: ${nonce}`)
      throw new WalnutAdminExceptionInvalidSignature()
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
    config: ISignV1VerifyInput['config'],
  ): void {
    if (config.shadowSampleRate <= 0) return
    if (Math.random() >= config.shadowSampleRate) return

    try {
      const v2Req = req as IWalnutAdminExpressRequest & { rawBody?: Buffer }
      const ts = Number(readSignGuardHeader(req, 'x-timestamp'))
      const now = Date.now()
      const contentLength = Number(readSignGuardHeader(req, 'content-length') ?? '0')
      const hasDeclaredBody =
        (Number.isFinite(contentLength) && contentLength > 0) ||
        readSignGuardHeader(req, 'transfer-encoding') !== undefined
      const rawBody = v2Req.rawBody

      let reason = 'ok'
      if (!Number.isFinite(ts)) reason = 'invalid_timestamp'
      else if (now - ts > SIGN_V2_PAST_SKEW_MS || ts - now > SIGN_V2_FUTURE_SKEW_MS)
        reason = 'timestamp_outside_v2_window'
      else if (hasDeclaredBody && rawBody === undefined) reason = 'raw_body_unavailable'
      else if (
        rawBody !== undefined &&
        rawBody.length > 0 &&
        normalizeSignV2ContentType(readSignGuardHeader(req, 'content-type')) !== 'application/json'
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
}
