import type { ConfigService } from '@nestjs/config'
import type { AuthSessionService } from '@walnut-server/auth'
import type { AppTechCacheRsaService, AppTechCacheSignService } from '@walnut-server/cache'
import type { Buffer } from 'node:buffer'
import type { ISignVerifyInput, WalnutAdminSignV2ExpressRequest } from './sign-shared-types'
import type { SignTicketHelper } from './sign-ticket'
import { createHmac } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { getWalnutAdminCookieString } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import {
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
} from '@walnut-server/security/sign/sign-v2'
import { digestLogIdentifier } from '@walnut-server/utils'
import {
  buildSignV2Raw,
  MINIAPP_SIGN_UA,
  parseSignV2Envelope,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_PAST_SKEW_MS,
  signV2EpochsForVerification,
} from '@walnut/utils/sign-raw'
import { getAesKey, secretDigest, timingSafeCompare } from './sign-crypto'
import { resolveSignDeviceSource } from './sign-device-source'
import {
  isSignGuardNonce,
  parseSignGuardTimestamp,
  readSignGuardHeader,
  resolveSignGuardBody,
  resolveSignRequestTarget,
} from './sign-request-normalizer'

/**
 * v2 验签器（`X-Sign-Version: 2` + `v2.<kid>.<hmac>`）：
 * 时间窗 → kid 白名单 → nonce 形态（v2 命名空间仅用于最终写入）→ signTicket（browser）→
 * aesKey → 双/单因子 HKDF → 基于 rawBody 的 canonical v2 → 常量时间比对 →
 * **验签通过后**原子记录 nonce（`SET NX EX` 240s，SEC-5）→ 挂 `req.walnutSignV2`。
 * 只做协议校验；策略门控 / 版本门控 / sign 指标 / 拒绝日志在 guard + observer。
 */
export class SignV2Verifier {
  constructor(
    private readonly configService: ConfigService,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cacheRsaService: AppTechCacheRsaService,
    private readonly authSessionService: AuthSessionService,
    private readonly signTicket: SignTicketHelper,
    private readonly logger: Logger,
  ) {}

  async verify(input: ISignVerifyInput): Promise<void> {
    const { req, clientType, profile, path } = input
    const v2Req = req as WalnutAdminSignV2ExpressRequest
    const sign = readSignGuardHeader(req, 'x-sign')
    const nonce = readSignGuardHeader(req, 'x-nonce')
    const timestamp = readSignGuardHeader(req, 'x-timestamp')
    const ua = profile.native ? MINIAPP_SIGN_UA : readSignGuardHeader(req, 'user-agent')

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
    const legacyKeyId = readSignGuardHeader(req, 'x-sign-key-id')
    const legacyMode = readSignGuardHeader(req, 'x-sign-mode')
    if (legacyKeyId !== undefined || legacyMode !== undefined) {
      this.logger.error(
        `Sign guard: retired signKey headers are not allowed with v2 ` +
          `(client=${clientType}, hasKeyId=${legacyKeyId !== undefined}, hasMode=${legacyMode !== undefined})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 1. 时间戳：格式错 40112；越窗 40113（仅时间窗 —— 客户端只重签一次，不丢 aesKey）。
    const ts = parseSignGuardTimestamp(timestamp)
    if (ts === null) {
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
    if (!isSignGuardNonce(nonce)) {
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
      await this.signTicket.validate(deviceId, signTicket, req)
    }

    // 7. AES Key（握手协商；缺失 → 40113，与 v1 同语义）
    const aesKey = await getAesKey(this.cacheSignService, deviceId, this.logger)

    // 8. canonical v2：body hash 必须基于实际 wire 字节（rawBody）+ 归一 content-type。
    const body = resolveSignGuardBody(v2Req)
    if (!body.ok) {
      if (body.reason === 'raw_body_unavailable') {
        this.logger.error(
          `Sign guard: v2 raw body unavailable (client=${clientType}, endpoint=${digestLogIdentifier(path)}); ` +
            'refusing to hash a reconstructed body (no v1 downgrade)',
        )
      } else {
        this.logger.error(
          `Sign guard: v2 only supports application/json bodies ` +
            `(got=${body.normalizedContentType === '' ? 'empty' : body.normalizedContentType}, ` +
            `client=${clientType}, endpoint=${digestLogIdentifier(path)})`,
        )
      }
      throw new WalnutAdminExceptionInvalidSignature()
    }
    const { bodySha256Hex, contentType } = body
    const { query } = resolveSignRequestTarget(req, this.configService)
    const ticketId = readSignGuardHeader(req, 'x-sign-ticket') ?? ''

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
      `Sign guard: v2 raw length=${raw.length}, raw digest=${secretDigest(raw)}, ` +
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
    if (!timingSafeCompare(envelope.hmac, serverSign)) {
      this.logger.error(
        `Sign guard: v2 signature mismatch (${factor}, kid=${envelope.kid}, ` +
          `client=${clientType}, native=${profile.native})\n` +
          `  Client digest: ${secretDigest(envelope.hmac)}\n` +
          `  Server digest: ${secretDigest(serverSign)}\n` +
          `  Raw length: ${raw.length}, raw digest: ${secretDigest(raw)}`,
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
  }
}
