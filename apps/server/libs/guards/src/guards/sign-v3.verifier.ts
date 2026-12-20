import type { IWalnutAdminClientType } from '@walnut/contract'
import type { ISignRequestProfile } from './sign-device-source'
import { Buffer } from 'node:buffer'
import { ConfigService } from '@nestjs/config'
import {
  AuthSessionService,
  normalizeAuthSessionKeyHash,
  parseSessionKeyPublicKey,
  verifySessionKeyEs256,
} from '@walnut-server/auth'
import { AppTechCacheSignService } from '@walnut-server/cache'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionSessionKeyInvalid,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSessionKeyRevoked,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminConstSessionKeyRecordState,
  WalnutAdminConstSignV3Reason,
} from '@walnut/contract'
import {
  buildSignV3Raw,
  isSignV3Nonce,
  isSignV3TimestampInWindow,
  parseSignV3Envelope,
  parseSignV3Timestamp,
  SIGN_V3_FUTURE_SKEW_MS,
  SIGN_V3_PAST_SKEW_MS,
  SIGN_V3_SID_PATTERN,
} from '@walnut/sign-sdk/protocol'
import {
  MINIAPP_SIGN_UA,
  signV2EpochForTimestamp,
  signV2KidForEpoch,
  splitPathAndQuery,
  stripApiPrefix,
} from '@walnut/utils/sign-raw'
import { resolveSignDeviceSource } from './sign-device-source'
import { resolveSignGuardBody } from './sign-request-body'

/**
 * Sign v3 验签成功后挂在 express request 上的上下文（供响应签名适配读取）。
 *
 * 命名沿用既有 `req.walnutSignV2`（响应签名 interceptor 只读这个字段）：
 * - `version: 3`、`factor: 'session-key'`；
 * - `kid` = **响应 kid** `e<epoch>`（响应签仍是 HMAC v2 信封 `v2.<e-epoch>.<hmac>`）；
 * - `requestKid` = v3 请求的 `sk1-…` kid（仅诊断用，绝不进响应信封）。
 * TODO(round12): 后续可统一改名为 `walnutRequestSign`；当前保持最小适配面。
 */
export interface IWalnutSignV3RequestSignContext {
  version: 3
  /** 响应 kid `e<epoch>`（不是 v3 请求 kid） */
  kid: string
  requestKid: string
  alg: 'ES256'
  sid: string
  epoch: number
  responseKid: string
  factor: 'session-key'
  ticketId: string
  aesKey: string
  sessionKeyHash: Buffer | null
  nonce: string
}

export type SignV3ExpressRequest = IWalnutAdminExpressRequest & {
  rawBody?: Buffer
  walnutSignV2?: IWalnutSignV3RequestSignContext | { version: 2 }
}

export interface ISignV3VerifyInput {
  req: IWalnutAdminExpressRequest
  clientType: IWalnutAdminClientType
  profile: ISignRequestProfile
  /** 业务路径（已剥 `/{prefix}/v{version}`、无 query；与 canonical 同口径） */
  path: string
}

const R = WalnutAdminConstSignV3Reason
const RECORD_RETIRING = WalnutAdminConstSessionKeyRecordState.RETIRING

/**
 * Sign v3（每会话 P-256 / ES256）请求验签器（ADR 0055 §4.4）——guard 只做版本分派与指标编排。
 * 顺序：已认证 sid → 旧头 → 信封/版本头 → 时间窗(40113) → nonce → 设备来源 → 会话记录 →
 * key 状态/kid/过期/alg/SPKI → canonical（共享 `buildSignV3Raw`）→ ECDSA → 验签后写 nonce →
 * 挂响应签上下文。错误类别：40125 无 key/无 sid；40126 信封/nonce/kid/签名/body/重放；
 * 40127 已撤销；40113 越窗；40101 会话缺失。绝不 v3 失败再试 v2；不信任客户端自报 alg/sid。
 */
export class SignV3Verifier {
  constructor(
    private readonly configService: ConfigService,
    private readonly authSessionService: AuthSessionService,
    private readonly cacheSignService: AppTechCacheSignService,
  ) {}

  async verify(input: ISignV3VerifyInput): Promise<void> {
    const { req, profile, path } = input
    const v3Req = req as SignV3ExpressRequest
    const user = req.user

    // 1. 必须已认证：v3 只用于已登录请求（匿名请求继续 v2 anon:req，无 v3 key）。
    const sid = typeof user?.sid === 'string' ? user.sid.toLowerCase() : ''
    if (
      user === undefined ||
      user === null ||
      typeof user.userId !== 'string' ||
      user.userId === '' ||
      !SIGN_V3_SID_PATTERN.test(sid)
    ) {
      throw this.required(R.SESSION_REQUIRED)
    }

    // 2. 旧 native signKey 头不与 v3 混用（任一带上即拒，不解析 / 不回落）。
    if (
      this.readHeader(req, 'x-sign-key-id') !== undefined ||
      this.readHeader(req, 'x-sign-mode') !== undefined
    ) {
      throw this.invalid(R.ENVELOPE_INVALID)
    }

    // 3. 信封与版本头严格一致：`X-Sign-Version` 必须是 "3"，`X-Sign` 必须是 `v3.<kid>.<sig>`。
    const sign = this.readHeader(req, 'x-sign')
    const nonce = this.readHeader(req, 'x-nonce')
    const timestampHeader = this.readHeader(req, 'x-timestamp')
    const ua = profile.native ? MINIAPP_SIGN_UA : this.readHeader(req, 'user-agent')
    const versionHeader = this.readHeader(req, 'x-sign-version')

    if (
      versionHeader !== '3' ||
      sign === undefined ||
      nonce === undefined ||
      timestampHeader === undefined ||
      ua === undefined
    ) {
      throw this.invalid(R.ENVELOPE_INVALID)
    }

    const envelope = parseSignV3Envelope(sign)
    if (envelope === null) {
      throw this.invalid(R.ENVELOPE_INVALID)
    }

    // 4. 时间窗：非整数毫秒 / 格式错 → 40126 timestamp_invalid；越窗 → 40113（只重签）。
    const ts = parseSignV3Timestamp(timestampHeader)
    if (ts === null) {
      throw this.invalid(R.TIMESTAMP_INVALID)
    }
    const now = Date.now()
    if (now - ts > SIGN_V3_PAST_SKEW_MS || ts - now > SIGN_V3_FUTURE_SKEW_MS) {
      throw new WalnutAdminExceptionExpiredSignature()
    }
    if (!isSignV3TimestampInWindow(ts, now)) {
      throw new WalnutAdminExceptionExpiredSignature()
    }

    // 5. nonce 形态（32 位小写 hex；只读，不写缓存 —— 写入延后到验签通过后）。
    if (!isSignV3Nonce(nonce)) {
      throw this.invalid(R.NONCE_INVALID)
    }

    // 6. 设备来源（浏览器只认签名 DEVICE_ID cookie；native 只认 AT 绑定的 x-device-id）。
    const deviceResolution = resolveSignDeviceSource(req)
    if (!deviceResolution.ok) {
      throw this.invalid(R.ENVELOPE_INVALID, { device: deviceResolution.reason })
    }
    const { deviceId } = deviceResolution

    // 7. 取会话记录（与 JWT 校验同一会话键；记录缺失 → 40101）。
    const session = await this.authSessionService.getAuthSessionRecord(user.userId, deviceId, sid)
    if (session === null) {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    const sessionKeys = session.sessionKeys
    const state = sessionKeys?.state ?? 'none'

    if (state === 'none') {
      throw this.required(R.NO_SESSION_KEY)
    }
    if (state === 'revoked') {
      throw this.revoked(R.KEY_STATE_REVOKED)
    }

    const key = sessionKeys?.keys.find((item) => item.kid === envelope.kid)
    if (key === undefined) {
      throw this.invalid(R.UNKNOWN_KID)
    }
    if (key.state === RECORD_RETIRING && typeof key.retireAt === 'number' && now > key.retireAt) {
      throw this.invalid(R.KID_EXPIRED)
    }
    if (key.alg !== 'ES256') {
      throw this.invalid(R.KEY_INVALID)
    }

    // 会话记录里的 SPKI 必须仍是 canonical P-256 SPKI 且 kid 自洽（防记录损坏 / 篡改）。
    const parsedKey = parseSessionKeyPublicKey(key.spki)
    if (parsedKey === null || parsedKey.kid !== key.kid) {
      throw this.invalid(R.KEY_INVALID)
    }

    // 8. canonical v3：复用共享 `buildSignV3Raw`；body 口径与 v2 同源（实际 wire 字节 rawBody）。
    const body = resolveSignGuardBody(v3Req)
    if (!body.ok) {
      throw this.invalid(R.BODY_INVALID)
    }
    const { bodySha256Hex, contentType } = body
    const APIPrefix = this.configService.get<string>('app.api.prefix')!
    const APIVersion = this.configService.get<string>('app.api.version')!
    const { query } = splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion))
    const ticketId = this.readHeader(req, 'x-sign-ticket') ?? ''

    let raw: string
    try {
      raw = buildSignV3Raw({
        method: req.method,
        path,
        ...(query === undefined ? {} : { query }),
        ...(contentType === '' ? {} : { contentType }),
        bodySha256Hex,
        timestamp: ts,
        nonce,
        kid: envelope.kid,
        sid,
        ...(ticketId === '' ? {} : { ticketId }),
        ua,
      })
    } catch {
      throw this.invalid(R.ENVELOPE_INVALID)
    }

    // 9. ECDSA（ES256）验签：只使用会话记录里的 SPKI（不信任请求自报 alg / 曲线 / 公钥）。
    //    验签失败不写 nonce；签名编码 / SPKI 异常一律 false。
    if (!(await verifySessionKeyEs256(key.spki, raw, envelope.signature))) {
      throw this.invalid(R.SIGNATURE_INVALID)
    }

    // 10. 验签通过后才写 nonce（独立 V3 命名空间，SET NX EX 240s）；重放 / 并发后到者 40126。
    const recorded = await this.cacheSignService.setNonceCacheV3(envelope.kid, nonce)
    if (!recorded) {
      throw this.invalid(R.NONCE_REPLAY)
    }

    // 11. 响应签上下文：响应 kid 用 `e<epoch>`（不是 v3 kid）；aesKey 仅用于 kResp，
    //     缺失不拒绝普通 v3 请求（响应签届时因无 aesKey 跳过，客户端 fail-closed 40099）。
    const epoch = signV2EpochForTimestamp(ts)
    const responseKid = signV2KidForEpoch(epoch)

    let aesKey: string | null = null
    try {
      aesKey = (await this.cacheSignService.getAesKeyCache(deviceId)) ?? null
    } catch {
      aesKey = null
    }

    v3Req.walnutSignV2 = {
      version: 3,
      kid: responseKid,
      requestKid: envelope.kid,
      alg: 'ES256',
      sid,
      epoch,
      responseKid,
      factor: 'session-key',
      ticketId,
      aesKey: aesKey ?? '',
      sessionKeyHash: normalizeAuthSessionKeyHash(session.authSessionKeyHash),
      nonce,
    }
  }

  /* ------------------------------------------------------------------ */
  /* body / header / error helpers                                       */
  /* ------------------------------------------------------------------ */

  private readHeader(req: IWalnutAdminExpressRequest, name: string): string | undefined {
    const value = req.headers?.[name]
    if (typeof value === 'string' && value !== '') return value
    if (Array.isArray(value)) {
      const first = value[0]
      return typeof first === 'string' && first !== '' ? first : undefined
    }
    return undefined
  }

  private invalid(reason: string, meta: Record<string, unknown> = {}) {
    return new WalnutAdminExceptionSessionKeyInvalid({ meta: { reason, ...meta } })
  }

  private required(reason: string) {
    return new WalnutAdminExceptionSessionKeyRequired({ meta: { reason } })
  }

  private revoked(reason: string) {
    return new WalnutAdminExceptionSessionKeyRevoked({ meta: { reason } })
  }
}
