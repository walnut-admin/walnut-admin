import type { ISignPreAuthKeyRecord } from '@walnut-server/security/sign/preauth-key'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { ISignRequestProfile } from './sign-device-source'
import { Buffer } from 'node:buffer'
import { ConfigService } from '@nestjs/config'
import { verifySessionKeyEs256 } from '@walnut-server/auth'
import { AppTechCacheSignService } from '@walnut-server/cache'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionSessionKeyInvalid,
  WalnutAdminExceptionSessionKeyRequired,
} from '@walnut-server/exceptions/business/auth'
import { parsePreAuthKeyMaterial } from '@walnut-server/security/sign/preauth-key'
import { WalnutAdminConstSignV3Reason } from '@walnut/contract'
import {
  buildSignV3PreRaw,
  isSignV3Nonce,
  parseSignV3PreEnvelope,
  parseSignV3Timestamp,
  preAuthKeyKidForSpki,
  SIGN_V3_FUTURE_SKEW_MS,
  SIGN_V3_PAST_SKEW_MS,
} from '@walnut/sign-sdk/protocol'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { resolveSignDeviceSource } from './sign-device-source'
import {
  readSignGuardHeader,
  resolveSignGuardBody,
  resolveSignRequestTarget,
} from './sign-request-normalizer'

/**
 * pre-auth v3-pre 验签成功后挂到 request 的只读上下文（无敏感值；不是响应签上下文——匿名响应不签）。
 * TODO(round12): 与 session v3 的 `walnutSignV2` 命名统一（`walnutRequestSign`）时一并收敛。
 */
export interface IWalnutSignV3PreAuthContext {
  version: 3
  scope: 'pre-auth'
  kid: string
  alg: 'ES256'
  deviceId: string
  nonce: string
  ticketId: string
}

export type SignV3PreExpressRequest = IWalnutAdminExpressRequest & {
  rawBody?: Buffer
  walnutSignV3Pre?: IWalnutSignV3PreAuthContext
}

export interface ISignV3PreAuthVerifyInput {
  req: IWalnutAdminExpressRequest
  clientType: IWalnutAdminClientType
  profile: ISignRequestProfile
  /** 业务路径（已剥 `/{prefix}/v{version}`、无 query；与 canonical 同口径） */
  path: string
  /**
   * MFA-pending 已认证请求的唯一例外：guard 已按服务端状态确认「无 sk1 + fresh + MFA 未完成」，
   * 才允许用设备级 `pk1-` 的 v3-pre 签 MFA 收尾端点。普通已认证请求不得带该字段。
   */
  authenticatedPending?: { userId: string; sid: string }
}

const R = WalnutAdminConstSignV3Reason

/**
 * `v3-pre` 验签器（未登录 admin / desktop 的 pre-auth B2；以及 MFA-pending 已认证请求的受限例外）：
 * 信封（`v3.<pk1-…>`）→ 时间窗(40113) → nonce → `resolveSignDeviceSource` 取 deviceId →
 * 设备 pre-auth key（无 → 40125 `preauth_key_required`；kid 不匹配 → 40126 `preauth_key_unknown`；
 * SPKI 非法 / kid 不自洽 → 40126 `preauth_key_invalid`）→ `buildSignV3PreRaw`（deviceId 代 sid）→
 * ECDSA（只信记录里的 SPKI）→ 验签通过后 `SET NX EX` 写 `:V3P:` nonce → 挂 `walnutSignV3Pre`。
 * 已认证请求默认**不得**走本 verifier；只有 guard 传入 `authenticatedPending`（服务端已确认
 * MFA-pending：无 sk1 + fresh + MFA 未完成）才允许。`sk1-` 信封在这里也一律 40126。
 */
export class SignV3PreAuthVerifier {
  constructor(
    private readonly configService: ConfigService,
    private readonly cacheSignService: AppTechCacheSignService,
  ) {}

  async verify(input: ISignV3PreAuthVerifyInput): Promise<void> {
    const { req, profile, path } = input
    const preReq = req as SignV3PreExpressRequest

    // 防御：已认证请求只能走 session v3（sk1-）；唯一例外是 guard 已判定并传入的 MFA-pending 通道。
    if (req.user !== undefined && req.user !== null) {
      const pending = input.authenticatedPending
      if (
        pending === undefined ||
        req.user.userId !== pending.userId ||
        typeof req.user.sid !== 'string' ||
        req.user.sid.toLowerCase() !== pending.sid
      ) {
        throw this.invalid(R.PREAUTH_ENVELOPE_INVALID)
      }
    }

    const sign = readSignGuardHeader(req, 'x-sign')
    const nonce = readSignGuardHeader(req, 'x-nonce')
    const timestampHeader = readSignGuardHeader(req, 'x-timestamp')
    const ua = profile.native ? MINIAPP_SIGN_UA : readSignGuardHeader(req, 'user-agent')
    const versionHeader = readSignGuardHeader(req, 'x-sign-version')

    if (
      versionHeader !== '3' ||
      sign === undefined ||
      nonce === undefined ||
      timestampHeader === undefined ||
      ua === undefined
    ) {
      throw this.invalid(R.PREAUTH_ENVELOPE_INVALID)
    }

    const envelope = parseSignV3PreEnvelope(sign)
    if (envelope === null) {
      throw this.invalid(R.PREAUTH_ENVELOPE_INVALID)
    }

    const ts = parseSignV3Timestamp(timestampHeader)
    if (ts === null) {
      throw this.invalid(R.TIMESTAMP_INVALID)
    }
    const now = Date.now()
    if (now - ts > SIGN_V3_PAST_SKEW_MS || ts - now > SIGN_V3_FUTURE_SKEW_MS) {
      throw new WalnutAdminExceptionExpiredSignature()
    }

    if (!isSignV3Nonce(nonce)) {
      throw this.invalid(R.NONCE_INVALID)
    }

    // 未登录只允许浏览器载体（native 无 AT 一律拒；`@NativePreAuth` 入口已被 policy 跳过）。
    const deviceResolution = resolveSignDeviceSource(req)
    if (!deviceResolution.ok) {
      throw this.invalid(R.PREAUTH_DEVICE_MISSING, { device: deviceResolution.reason })
    }
    const { deviceId } = deviceResolution

    const record = await this.cacheSignService.getPreAuthKeyCache<ISignPreAuthKeyRecord>(deviceId)
    if (record === null || record === undefined || record.state !== 'active') {
      throw this.required(R.PREAUTH_KEY_REQUIRED)
    }
    if (record.activeKid !== envelope.kid) {
      throw this.invalid(R.PREAUTH_KEY_UNKNOWN)
    }

    const material = parsePreAuthKeyMaterial({
      kid: record.activeKid,
      alg: record.alg,
      publicKey: record.spki,
    })
    if (
      material === null ||
      material.spkiSha256Hex !== record.spkiSha256Hex ||
      preAuthKeyKidForSpki(record.spki) !== record.activeKid
    ) {
      throw this.invalid(R.PREAUTH_KEY_INVALID)
    }

    const body = resolveSignGuardBody(preReq)
    if (!body.ok) {
      throw this.invalid(R.PREAUTH_BODY_INVALID)
    }

    const { query } = resolveSignRequestTarget(req, this.configService)
    const ticketId = readSignGuardHeader(req, 'x-sign-ticket') ?? ''

    let raw: string
    try {
      raw = buildSignV3PreRaw({
        method: req.method,
        path,
        ...(query === undefined ? {} : { query }),
        ...(body.contentType === '' ? {} : { contentType: body.contentType }),
        bodySha256Hex: body.bodySha256Hex,
        timestamp: ts,
        nonce,
        kid: envelope.kid,
        deviceId,
        ...(ticketId === '' ? {} : { ticketId }),
        ua,
      })
    } catch {
      throw this.invalid(R.PREAUTH_ENVELOPE_INVALID)
    }

    if (!(await verifySessionKeyEs256(record.spki, raw, envelope.signature))) {
      throw this.invalid(R.PREAUTH_SIGNATURE_INVALID)
    }

    // 验签通过后才写 nonce（独立 V3P 命名空间；重放 / 并发后到者 40126）。
    const recorded = await this.cacheSignService.setNonceCacheV3Pre(envelope.kid, nonce)
    if (!recorded) {
      throw this.invalid(R.PREAUTH_NONCE_REPLAY)
    }

    preReq.walnutSignV3Pre = {
      version: 3,
      scope: 'pre-auth',
      kid: envelope.kid,
      alg: 'ES256',
      deviceId,
      nonce,
      ticketId,
    }
  }

  private invalid(reason: string, meta: Record<string, unknown> = {}) {
    return new WalnutAdminExceptionSessionKeyInvalid({ meta: { reason, ...meta } })
  }

  private required(reason: string) {
    return new WalnutAdminExceptionSessionKeyRequired({ meta: { reason } })
  }
}
