import type { P256Provider } from '@walnut/crypto-sdk/p256-purejs'
import type {
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyRotateRequest,
  SessionKeyRotateResponse,
  SessionKeyStatus,
  SessionKeyTransportPort,
} from '@walnut/session-key-sdk'
import type { KeyValueStorage } from '@/utils/storage'
import { createHash, randomBytes } from 'node:crypto'
import { resolveSignV3Capabilities } from '@walnut/contract'
import { createPureJsP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256-purejs'
import {
  buildSessionKeyPopRaw,
  buildSignV3Raw,
  MINIAPP_SIGN_UA,
  parseSignV3Envelope,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'

/**
 * 会话密钥单测夹具：**真实 pure-JS P-256**（noble + 真 CSPRNG）的假 server + 内存存储。
 * 不 mock 任何密码学：PoP 与 v3 请求签名都由 `verifyP256Sha256` 真实验签，canonical 用
 * `@walnut/sign-sdk/protocol` 的 `buildSignV3Raw` 重建（与 server 同源）。
 */

export const TEST_SID = 'a'.repeat(32)
export const TEST_USER_ID = 'user-1'
export const TEST_DEVICE_ID = `d1_${'b'.repeat(32)}`

export function createTestP256Provider(): P256Provider {
  return createPureJsP256Provider({
    randomBytes: (length: number) => new Uint8Array(randomBytes(length)),
  })
}

export interface MemoryTestStorage extends KeyValueStorage {
  readonly map: Map<string, string>
}

export function createMemoryStorage(): MemoryTestStorage {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
      return true
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

export function sha256HexOfText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 服务端口径重建 v3 canonical（给定 server 侧已知字段；不解析客户端 raw）。 */
export function buildExpectedV3Raw(parts: {
  method: string
  path: string
  query?: string
  contentType?: string
  wireBody?: string | null
  ticketId?: string
  timestamp: number | string
  nonce: string
  kid: string
  sid: string
  ua?: string
}): string {
  return buildSignV3Raw({
    method: parts.method,
    path: parts.path,
    ...(parts.query === undefined ? {} : { query: parts.query }),
    ...(parts.contentType === undefined ? {} : { contentType: parts.contentType }),
    bodySha256Hex: sha256HexOfText(parts.wireBody ?? ''),
    timestamp: parts.timestamp,
    nonce: parts.nonce,
    kid: parts.kid,
    sid: parts.sid,
    ...(parts.ticketId === undefined ? {} : { ticketId: parts.ticketId }),
    ua: parts.ua ?? MINIAPP_SIGN_UA,
  })
}

export interface VerifyV3Result {
  readonly ok: boolean
  readonly kid: string | null
  readonly raw: string
}

/**
 * 用真实纯 JS ES256 验证客户端产出的 v3 头：解析信封 → 重建 canonical → `verifyP256Sha256`。
 */
export async function verifyV3Headers(input: {
  headers: Record<string, string>
  spki: string
  sid: string
  method: string
  path: string
  query?: string
  contentType?: string
  wireBody?: string | null
  ticketId?: string
  ua?: string
}): Promise<VerifyV3Result> {
  const headers = input.headers
  const envelope = parseSignV3Envelope(headers['X-Sign'] ?? '')
  if (envelope === null) return { ok: false, kid: null, raw: '' }
  if (headers['X-Sign-Version'] !== '3') return { ok: false, kid: envelope.kid, raw: '' }
  const raw = buildExpectedV3Raw({
    method: input.method,
    path: input.path,
    ...(input.query === undefined ? {} : { query: input.query }),
    ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
    wireBody: input.wireBody ?? null,
    ...(input.ticketId === undefined ? {} : { ticketId: input.ticketId }),
    timestamp: headers['X-Timestamp'] ?? '',
    nonce: headers['X-Nonce'] ?? '',
    kid: envelope.kid,
    sid: input.sid,
    ...(input.ua === undefined ? {} : { ua: input.ua }),
  })
  const ok = await verifyP256Sha256(input.spki, raw, envelope.signature)
  return { ok, kid: envelope.kid, raw }
}

export interface FakeSessionKeyServerOptions {
  /** 本会话处于 MFA-pending（status 报 mfa_pending；不登记 sk1）。 */
  mfaPending?: boolean
  /** fresh-login 窗口（register 前）；false → register 40127 register_not_fresh。 */
  fresh?: boolean
  userId?: string
  deviceId?: string
  /** 前 N 次 register 以 40128（可重取 challenge）拒绝。 */
  registerFailures?: number
  /** 旧服务端：status 探针本身失败（404 等）—— V3R-06 40112 粘性回退测试。 */
  statusError?: { code: number; reason: string }
  /** register 以指定 40127 reason 拒绝（如 rotation_in_progress 分类测试）。 */
  registerReject?: { code: number; reason: string }
  /** 假时钟（rotate 宽限）。 */
  now?: () => number
  /** 轮换后旧 key 宽限（ms，默认 120s）。 */
  rotateGraceMs?: number
}

export interface FakeSessionKeyServer extends SessionKeyTransportPort {
  readonly calls: {
    challenge: number
    register: number
    rotate: number
    revoke: number
    status: number
  }
  readonly registered: () => { kid: string; spki: string; fp: string } | null
  readonly setFresh: (fresh: boolean) => void
  readonly setRegisterFailures: (count: number) => void
  /** 模拟服务端 sessionKeys 丢失（会话 / AT 保留）：active / retiring / revoked 全部清空 → state=none。 */
  readonly dropActive: () => void
  /** 动态设置 / 清除 register 的 40127 拒绝（终态回归：如 register_not_fresh）。 */
  readonly setRegisterReject: (next: { code: number; reason: string } | null) => void
  readonly revokeCalls: () => number
}

function httpLikeError(code: number, reason: string): Error {
  return Object.assign(new Error(`fake session-key ${code} ${reason}`), {
    code,
    meta: { reason },
  })
}

/**
 * 假会话密钥服务端（真实验签 PoP；不 mock 密码学）。传输端口直接实现（不经 HTTP）。
 */
export function createFakeSessionKeyServer(
  options: FakeSessionKeyServerOptions = {},
  sid: string = TEST_SID,
): FakeSessionKeyServer {
  const mfaPending = options.mfaPending ?? false
  let fresh = options.fresh ?? true
  let registerFailures = options.registerFailures ?? 0
  let registerReject = options.registerReject ?? null
  const userId = options.userId ?? TEST_USER_ID
  const deviceId = options.deviceId ?? TEST_DEVICE_ID
  let active: { kid: string; spki: string; fp: string } | null = null
  let retiring: { kid: string; spki: string; fp: string; retireAt: number } | null = null
  let revoked = false
  let revokeCount = 0
  const clock = options.now ?? Date.now
  const graceMs = options.rotateGraceMs ?? 120_000
  const challenges = new Map<
    string,
    { challenge: string; purpose: 'register' | 'rotate'; issuedAt: number; expiresAt: number }
  >()
  const calls = { challenge: 0, register: 0, rotate: 0, revoke: 0, status: 0 }

  return {
    calls,
    registered: () => active,
    setFresh: (next: boolean) => {
      fresh = next
    },
    setRegisterFailures: (count: number) => {
      registerFailures = count
    },
    dropActive: () => {
      active = null
      retiring = null
      revoked = false
    },
    setRegisterReject: (next: { code: number; reason: string } | null) => {
      registerReject = next
    },
    revokeCalls: () => revokeCount,

    async challenge(input: SessionKeyChallengeRequest): Promise<SessionKeyChallengeResponse> {
      calls.challenge += 1
      if (input.purpose === 'register' && active !== null) {
        throw httpLikeError(40127, 'already_registered')
      }
      if (input.purpose === 'rotate') {
        if (active === null) throw httpLikeError(40127, 'rotation_old_key_mismatch')
        if (retiring !== null && clock() < retiring.retireAt) {
          throw httpLikeError(40127, 'rotation_in_progress')
        }
        if (
          typeof input.previousKid === 'string' &&
          input.previousKid !== '' &&
          input.previousKid !== active.kid
        ) {
          throw httpLikeError(40127, 'rotation_old_key_mismatch')
        }
      }
      const now = clock()
      const id = `sc_${randomBytes(16).toString('hex')}`
      const record = {
        challenge: randomBytes(32).toString('base64url'),
        purpose: input.purpose,
        issuedAt: now,
        expiresAt: now + 120_000,
      }
      challenges.set(id, record)
      return {
        challengeId: id,
        challenge: record.challenge,
        purpose: input.purpose,
        sid,
        userId,
        deviceId,
        issuedAt: record.issuedAt,
        expiresAt: record.expiresAt,
      }
    },

    async register(input: SessionKeyRegisterRequest): Promise<SessionKeyRegisterResponse> {
      calls.register += 1
      const challenge = challenges.get(input.challengeId)
      challenges.delete(input.challengeId)
      if (challenge === undefined || challenge.purpose !== 'register') {
        throw httpLikeError(40128, 'challenge_invalid')
      }
      if (registerFailures > 0) {
        registerFailures -= 1
        throw httpLikeError(40128, 'pop_invalid')
      }
      if (registerReject !== null) {
        throw httpLikeError(registerReject.code, registerReject.reason)
      }
      if (active !== null) {
        if (active.kid === input.kid && active.spki === input.publicKey) {
          return {
            sid,
            kid: input.kid,
            alg: 'ES256',
            state: 'active',
            registeredAt: Date.now(),
          }
        }
        throw httpLikeError(40127, 'already_registered')
      }
      if (!fresh) throw httpLikeError(40127, 'register_not_fresh')
      if (input.alg !== 'ES256') throw httpLikeError(40128, 'alg_unsupported')
      let expectedKid: string
      let fp: string
      try {
        expectedKid = sessionKeyKidForSpki(input.publicKey)
        fp = sessionKeyFingerprint(input.publicKey)
      } catch {
        throw httpLikeError(40128, 'kid_mismatch')
      }
      if (expectedKid !== input.kid) throw httpLikeError(40128, 'kid_mismatch')
      const raw = buildSessionKeyPopRaw({
        purpose: 'register',
        sid,
        userId,
        deviceId,
        kid: input.kid,
        alg: 'ES256',
        spkiSha256Hex: fp,
        previousKid: '',
        challengeId: input.challengeId,
        challenge: challenge.challenge,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      })
      let ok = false
      try {
        ok = await verifyP256Sha256(input.publicKey, raw, input.signature)
      } catch {
        ok = false
      }
      if (!ok) throw httpLikeError(40128, 'pop_invalid')
      active = { kid: input.kid, spki: input.publicKey, fp }
      return {
        sid,
        kid: input.kid,
        alg: 'ES256',
        state: 'active',
        registeredAt: Date.now(),
      }
    },

    async rotate(input: SessionKeyRotateRequest): Promise<SessionKeyRotateResponse> {
      calls.rotate += 1
      const challenge = challenges.get(input.challengeId)
      challenges.delete(input.challengeId)
      if (challenge === undefined || challenge.purpose !== 'rotate') {
        throw httpLikeError(40128, 'challenge_invalid')
      }
      if (active === null) throw httpLikeError(40127, 'rotation_old_key_mismatch')
      if (retiring !== null && clock() < retiring.retireAt) {
        throw httpLikeError(40127, 'rotation_in_progress')
      }
      if (input.previousKid !== active.kid) {
        throw httpLikeError(40127, 'rotation_old_key_mismatch')
      }
      let expectedKid: string
      let fp: string
      try {
        expectedKid = sessionKeyKidForSpki(input.publicKey)
        fp = sessionKeyFingerprint(input.publicKey)
      } catch {
        throw httpLikeError(40128, 'kid_mismatch')
      }
      if (expectedKid !== input.kid) throw httpLikeError(40128, 'kid_mismatch')
      const raw = buildSessionKeyPopRaw({
        purpose: 'rotate',
        sid,
        userId,
        deviceId,
        kid: input.kid,
        alg: 'ES256',
        spkiSha256Hex: fp,
        previousKid: active.kid,
        challengeId: input.challengeId,
        challenge: challenge.challenge,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      })
      let newOk = false
      let oldOk = false
      try {
        newOk = await verifyP256Sha256(input.publicKey, raw, input.signature)
        oldOk = await verifyP256Sha256(active.spki, raw, input.previousSignature)
      } catch {
        newOk = false
        oldOk = false
      }
      if (!newOk || !oldOk) throw httpLikeError(40128, 'pop_invalid')
      const previous = active
      const retireAt = clock() + graceMs
      active = { kid: input.kid, spki: input.publicKey, fp }
      retiring = { ...previous, retireAt }
      return {
        activeKid: active.kid,
        previousKid: previous.kid,
        previousRetireAt: retireAt,
      }
    },

    async revoke(): Promise<boolean> {
      calls.revoke += 1
      revokeCount += 1
      revoked = true
      return true
    },

    async status(): Promise<SessionKeyStatus> {
      calls.status += 1
      if (options.statusError !== undefined) {
        throw httpLikeError(options.statusError.code, options.statusError.reason)
      }
      const capabilities = resolveSignV3Capabilities()
      const state = revoked ? 'revoked' : active !== null ? 'active' : 'none'
      let allowed = false
      let reason = 'fresh_login_ok'
      if (state === 'active') {
        allowed = false
        reason = 'already_registered'
      } else if (state === 'revoked') {
        allowed = false
        reason = 'key_state_revoked'
      } else if (mfaPending) {
        allowed = false
        reason = 'mfa_pending'
      } else if (!fresh) {
        allowed = false
        reason = 'register_not_fresh'
      } else {
        allowed = true
      }
      return {
        key: {
          state,
          activeKid: state === 'active' ? (active?.kid ?? null) : null,
          alg: state === 'active' ? 'ES256' : null,
          registeredAt: state === 'active' ? Date.now() : null,
          previousKid: retiring !== null && clock() < retiring.retireAt ? retiring.kid : null,
          previousRetireAt:
            retiring !== null && clock() < retiring.retireAt ? retiring.retireAt : null,
        },
        registration: { allowed, reason },
        signVersions: {
          accepted: [...capabilities.accepted],
          required: capabilities.required,
          recommended: capabilities.recommended,
        },
      }
    },
  }
}
