import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { MobileSigningPort } from '@/crypto/mobile-crypto-session'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { AuthRoutes } from '@walnut/contract'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import {
  buildSessionKeyPopRaw,
  buildSignV3Raw,
  parseSignV3Envelope,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { makeAccessToken } from '@/test-support'
import { createFetchHttpClient } from '../fetch-client'

/**
 * V3R-02 跨层回归（真实 runtime + 真实 SDK manager + 真实 P-256 + fake backend rotate 状态机）：
 * - rotate 成功 → 旧 key retiring 120s；宽限内再 rotate → 40127 rotation_in_progress → **不清会话 /
 *   本地 active 不变 / 旧 active key 仍签业务 v3** → 宽限后 rotate 成功；非 rotation 40127 仍 terminal。
 * - rotate 用基准 active key 预签 + `sign:'none'`；若走 manager signer，sid 锁 + reconcile 会死锁
 *   （30s 超时即失败）。设备 RSA / v2 用 fake MobileSigningPort（只走 v3）；P-256 / PoP / 验签全真实。
 */

const SID = 'f'.repeat(32)
const DEVICE_ID = `d1_${'f'.repeat(32)}`
const SESSION_KEY = Buffer.from('fedcba9876543210fedcba9876543210').toString('base64')
const AES_KEY = 'rotate-test-aes-key-0123456789'
const UA = 'walnut-miniapp'
const GRACE_MS = 120_000

type HeaderBag = IncomingMessage['headers']

function header(headers: HeaderBag, name: string): string {
  const value = headers[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? (value[0] ?? '') : ''
}

/** 已签名 v3 会话请求的成功响应签（kResp；与 `@walnut/request/response-sign` 同公式）。 */
function signResponse(record: RecordedRequest, bodyText: string, status = 200): string | null {
  const sign = header(record.headers, 'x-sign')
  if (!/^v3\.sk1-/.test(sign)) return null
  const nonce = header(record.headers, 'x-nonce')
  const timestamp = Number(header(record.headers, 'x-timestamp'))
  if (nonce === '' || !Number.isFinite(timestamp)) return null
  const epoch = Math.floor(timestamp / (12 * 60 * 60 * 1000))
  const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
      32,
    ),
  )
  const method = record.method.toUpperCase()
  const path =
    record.url
      .split('?')[0]!
      .replace(/^\/w\/v1/, '')
      .toLowerCase() || '/'
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(method)}:${method}\n` +
    `${Buffer.byteLength(path)}:${path}\n` +
    `${Buffer.byteLength(nonce)}:${nonce}\n` +
    `${Buffer.byteLength(String(status))}:${status}\n` +
    `${Buffer.byteLength(bodyHash)}:${bodyHash}\n`
  return `v3.e${epoch}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

interface RecordedRequest {
  method: string
  url: string
  headers: HeaderBag
  rawBody: string
  body: unknown
}

interface RotateKey {
  kid: string
  spki: string
  fp: string
}

interface ChallengeRecord {
  challengeId: string
  challenge: string
  purpose: 'register' | 'rotate'
  sid: string
  userId: string
  deviceId: string
  issuedAt: number
  expiresAt: number
  used: boolean
}

interface RotateState {
  mode: 'required'
  active: RotateKey | null
  retired: (RotateKey & { retireAt: number }) | null
  challenges: Map<string, ChallengeRecord>
  usedNonces: Set<string>
  verifiedRequests: { kid: string; path: string }[]
  rotateOk: number
  rotateInProgressRejects: number
  lastVerifiedKid: string | null
  rejectChallengeRotate40127Reason: string | null
  rejectRotate40127Reason: string | null
}

function createState(): RotateState {
  return {
    mode: 'required',
    active: null,
    retired: null,
    challenges: new Map(),
    usedNonces: new Set(),
    verifiedRequests: [],
    rotateOk: 0,
    rotateInProgressRejects: 0,
    lastVerifiedKid: null,
    rejectChallengeRotate40127Reason: null,
    rejectRotate40127Reason: null,
  }
}

describe('mobile V3R-02 · rotate 跨层（真实 runtime + SDK manager + 真实 P-256 + fake server 状态机）', () => {
  let server: Server
  let baseURL = ''
  let state: RotateState = createState()
  let requests: RecordedRequest[] = []
  const clock = { now: Date.now() }

  function sendJson(res: ServerResponse, body: unknown, status = 200): void {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  function sendSuccess(res: ServerResponse, data: unknown): void {
    sendJson(res, { code: 20000, msg: 'ok', data })
  }

  /** 已签名 v3 会话请求的成功壳需带响应签；未签名请求保持普通 JSON。 */
  function sendSignedSuccess(record: RecordedRequest, res: ServerResponse, data: unknown): void {
    const body = { code: 20000, msg: 'ok', data }
    const text = JSON.stringify(body)
    const signature = signResponse(record, text)
    if (signature === null) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(text)
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Response-Sign': signature })
    res.end(text)
  }

  function sendError(res: ServerResponse, code: number, reason?: string): void {
    sendJson(
      res,
      {
        code,
        msg: `error ${code}`,
        ...(reason === undefined ? {} : { meta: { reason } }),
        data: null,
      },
      401,
    )
  }

  function capability() {
    return { mode: 'required', accepted: [3], recommended: 3, required: true }
  }

  function sidFromAuthorization(record: RecordedRequest): string | null {
    const auth = header(record.headers, 'authorization')
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    const segment = token.split('.')[1]
    if (segment === undefined) return null
    try {
      const payload = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as {
        sid?: string
      }
      return payload.sid ?? null
    } catch {
      return null
    }
  }

  function unexpiredRetired(): (RotateKey & { retireAt: number }) | null {
    return state.retired !== null && state.retired.retireAt > clock.now ? state.retired : null
  }

  /** 服务端 v3 验签：active key，或 retiring 宽限内的旧 key（与真实 server 一致）。 */
  async function verifyV3(
    record: RecordedRequest,
  ): Promise<{ ok: true } | { ok: false; code: number; reason: string }> {
    const envelope = parseSignV3Envelope(header(record.headers, 'x-sign'))
    if (envelope === null) return { ok: false, code: 40126, reason: 'envelope_invalid' }
    const candidates: RotateKey[] = []
    if (state.active !== null) candidates.push(state.active)
    const retiring = unexpiredRetired()
    if (retiring !== null)
      candidates.push({ kid: retiring.kid, spki: retiring.spki, fp: retiring.fp })
    const signingKey = candidates.find((item) => item.kid === envelope.kid)
    if (signingKey === undefined) return { ok: false, code: 40126, reason: 'unknown_kid' }
    if (state.active === null) return { ok: false, code: 40126, reason: 'key_state_revoked' }

    const timestamp = Number(header(record.headers, 'x-timestamp'))
    if (!Number.isSafeInteger(timestamp))
      return { ok: false, code: 40126, reason: 'timestamp_invalid' }
    const skew = clock.now - timestamp
    if (skew > 120_000 || skew < -60_000) {
      return { ok: false, code: 40126, reason: 'timestamp_out_of_window' }
    }
    const nonce = header(record.headers, 'x-nonce')
    if (!/^[0-9a-f]{32}$/.test(nonce)) return { ok: false, code: 40126, reason: 'nonce_invalid' }
    if (state.usedNonces.has(nonce)) return { ok: false, code: 40126, reason: 'nonce_replay' }

    const sid = sidFromAuthorization(record)
    if (sid === null || sid !== SID) return { ok: false, code: 40126, reason: 'sid_mismatch' }

    const parsed = new URL(record.url, 'http://localhost')
    const path = parsed.pathname.replace(/^\/w\/v1/, '')
    const query = parsed.search === '' ? undefined : parsed.search.slice(1)
    const contentType = (header(record.headers, 'content-type').split(';')[0] ?? '')
      .trim()
      .toLowerCase()
    const bodyHash = createHash('sha256').update(record.rawBody, 'utf8').digest('hex')
    const raw = buildSignV3Raw({
      method: record.method,
      path,
      ...(query === undefined ? {} : { query }),
      ...(contentType === '' ? {} : { contentType }),
      bodySha256Hex: bodyHash,
      timestamp,
      nonce,
      kid: envelope.kid,
      sid,
      ticketId: header(record.headers, 'x-sign-ticket'),
      ua: UA,
    })
    const verified = await verifyP256Sha256(signingKey.spki, raw, envelope.signature)
    if (!verified) return { ok: false, code: 40126, reason: 'signature_invalid' }
    state.usedNonces.add(nonce)
    state.verifiedRequests.push({ kid: envelope.kid, path })
    state.lastVerifiedKid = envelope.kid
    return { ok: true }
  }

  async function verifyPopForRotate(
    payload: {
      challengeId: string
      kid: string
      publicKey: string
      signature: string
      previousKid: string
      previousSignature: string
    },
    challenge: ChallengeRecord,
    oldActive: RotateKey,
  ): Promise<boolean> {
    const fp = sessionKeyFingerprint(payload.publicKey)
    const raw = buildSessionKeyPopRaw({
      purpose: 'rotate',
      sid: challenge.sid,
      userId: challenge.userId,
      deviceId: challenge.deviceId,
      kid: payload.kid,
      alg: 'ES256',
      spkiSha256Hex: fp,
      previousKid: payload.previousKid,
      challengeId: challenge.challengeId,
      challenge: challenge.challenge,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
    })
    const newOk = await verifyP256Sha256(payload.publicKey, raw, payload.signature)
    const oldOk = await verifyP256Sha256(oldActive.spki, raw, payload.previousSignature)
    return newOk && oldOk
  }

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const rawBody = await readBody(req)
      let body: unknown
      if (rawBody !== '') {
        try {
          body = JSON.parse(rawBody)
        } catch {
          body = rawBody
        }
      }
      const record: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        rawBody,
        body,
      }
      requests.push(record)
      const path = record.url.split('?')[0] ?? record.url
      const sid = sidFromAuthorization(record)
      if (sid === null) {
        sendError(res, 40101)
        return
      }

      // ---- challenge（SignFree）----
      if (record.method === 'POST' && path === `/w/v1${AuthRoutes.SESSION_KEY_CHALLENGE}`) {
        const payload = body as { purpose?: 'register' | 'rotate'; previousKid?: string }
        if (payload.purpose === 'rotate') {
          if (state.rejectChallengeRotate40127Reason !== null) {
            sendError(res, 40127, state.rejectChallengeRotate40127Reason)
            return
          }
          if (state.active === null) {
            sendError(res, 40127, 'rotation_old_key_mismatch')
            return
          }
          if (unexpiredRetired() !== null) {
            state.rotateInProgressRejects += 1
            sendError(res, 40127, 'rotation_in_progress')
            return
          }
          if (
            typeof payload.previousKid === 'string' &&
            payload.previousKid !== '' &&
            payload.previousKid !== state.active.kid
          ) {
            sendError(res, 40127, 'rotation_old_key_mismatch')
            return
          }
        } else {
          if (state.active !== null) {
            sendError(res, 40127, 'already_registered')
            return
          }
        }
        const now = clock.now
        const created: ChallengeRecord = {
          challengeId: `sc_${randomBytes(16).toString('hex')}`,
          challenge: randomBytes(32).toString('base64url'),
          purpose: payload.purpose ?? 'register',
          sid,
          userId: 'user-1',
          deviceId: DEVICE_ID,
          issuedAt: now,
          expiresAt: now + 120_000,
          used: false,
        }
        state.challenges.set(created.challengeId, created)
        sendSuccess(res, {
          challengeId: created.challengeId,
          challenge: created.challenge,
          purpose: created.purpose,
          sid: created.sid,
          userId: created.userId,
          deviceId: created.deviceId,
          issuedAt: created.issuedAt,
          expiresAt: created.expiresAt,
        })
        return
      }

      // ---- register（SignFree，register PoP）----
      if (record.method === 'POST' && path === `/w/v1${AuthRoutes.SESSION_KEY_REGISTER}`) {
        const payload = body as {
          challengeId: string
          kid: string
          alg: string
          publicKey: string
          signature: string
        }
        const challenge = state.challenges.get(payload.challengeId)
        if (
          challenge === undefined ||
          challenge.used ||
          challenge.purpose !== 'register' ||
          challenge.expiresAt < clock.now
        ) {
          sendError(res, 40128, 'challenge_invalid')
          return
        }
        challenge.used = true
        if (payload.alg !== 'ES256' || payload.kid !== sessionKeyKidForSpki(payload.publicKey)) {
          sendError(res, 40128, 'kid_mismatch')
          return
        }
        const fp = sessionKeyFingerprint(payload.publicKey)
        const raw = buildSessionKeyPopRaw({
          purpose: 'register',
          sid: challenge.sid,
          userId: challenge.userId,
          deviceId: challenge.deviceId,
          kid: payload.kid,
          alg: 'ES256',
          spkiSha256Hex: fp,
          previousKid: '',
          challengeId: challenge.challengeId,
          challenge: challenge.challenge,
          issuedAt: challenge.issuedAt,
          expiresAt: challenge.expiresAt,
        })
        if (!(await verifyP256Sha256(payload.publicKey, raw, payload.signature))) {
          sendError(res, 40128, 'pop_invalid')
          return
        }
        state.active = { kid: payload.kid, spki: payload.publicKey, fp }
        state.retired = null
        sendSuccess(res, {
          sid,
          kid: payload.kid,
          alg: 'ES256',
          state: 'active',
          registeredAt: clock.now,
        })
        return
      }

      // ---- status（SignFree）----
      if (record.method === 'GET' && path === `/w/v1${AuthRoutes.SESSION_KEY_STATUS}`) {
        const retiring = unexpiredRetired()
        sendSuccess(res, {
          key: {
            state: state.active === null ? 'none' : 'active',
            activeKid: state.active?.kid ?? null,
            alg: 'ES256',
            registeredAt: state.active === null ? null : 1,
            previousKid: retiring?.kid ?? null,
            previousRetireAt: retiring?.retireAt ?? null,
          },
          registration:
            state.active === null
              ? { allowed: true, reason: 'fresh_login_ok' }
              : { allowed: false, reason: 'already_registered' },
          signVersions: capability(),
        })
        return
      }

      // ---- rotate（已签名 v3；用基准 active key 预签）----
      if (record.method === 'POST' && path === `/w/v1${AuthRoutes.SESSION_KEY_ROTATE}`) {
        if (state.rejectRotate40127Reason !== null) {
          sendError(res, 40127, state.rejectRotate40127Reason)
          return
        }
        const signed = await verifyV3(record)
        if (!signed.ok) {
          sendError(res, signed.code, signed.reason)
          return
        }
        const payload = body as {
          challengeId: string
          kid: string
          alg: string
          publicKey: string
          signature: string
          previousKid: string
          previousSignature: string
        }
        const challenge = state.challenges.get(payload.challengeId)
        if (
          challenge === undefined ||
          challenge.used ||
          challenge.purpose !== 'rotate' ||
          challenge.expiresAt < clock.now
        ) {
          sendError(res, 40128, 'challenge_invalid')
          return
        }
        challenge.used = true
        const oldActive = state.active
        if (oldActive === null) {
          sendError(res, 40127, 'rotation_old_key_mismatch')
          return
        }
        if (unexpiredRetired() !== null) {
          sendError(res, 40127, 'rotation_in_progress')
          return
        }
        if (payload.previousKid !== oldActive.kid) {
          sendError(res, 40127, 'rotation_old_key_mismatch')
          return
        }
        if (payload.kid === oldActive.kid) {
          sendError(res, 40128, 'kid_mismatch')
          return
        }
        if (payload.alg !== 'ES256' || payload.kid !== sessionKeyKidForSpki(payload.publicKey)) {
          sendError(res, 40128, 'kid_mismatch')
          return
        }
        if (!(await verifyPopForRotate(payload, challenge, oldActive))) {
          sendError(res, 40128, 'pop_invalid')
          return
        }
        const retireAt = clock.now + GRACE_MS
        state.retired = { kid: oldActive.kid, spki: oldActive.spki, fp: oldActive.fp, retireAt }
        state.active = {
          kid: payload.kid,
          spki: payload.publicKey,
          fp: sessionKeyFingerprint(payload.publicKey),
        }
        state.rotateOk += 1
        sendSignedSuccess(record, res, {
          activeKid: payload.kid,
          previousKid: oldActive.kid,
          previousRetireAt: retireAt,
        })
        return
      }

      // ---- 已登录业务（v3 验签成功壳带响应签）----
      if (record.method === 'GET' && path === '/w/v1/system/user/me') {
        const signed = await verifyV3(record)
        if (!signed.ok) {
          sendError(res, signed.code, signed.reason)
          return
        }
        sendSignedSuccess(record, res, { id: 'u1', userName: 'tester' })
        return
      }

      sendJson(
        res,
        { code: 40400, msg: `unhandled ${record.method} ${record.url}`, data: null },
        404,
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('fake server did not bind')
    baseURL = `http://127.0.0.1:${address.port}/w/v1`
  })

  beforeEach(() => {
    state = createState()
    requests = []
    clock.now = Date.now()
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)))
    })
  })

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 25))

  function setup() {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    store.setDeviceId(DEVICE_ID)
    store.setSession({
      accessToken: makeAccessToken({ sid: SID, expSeconds: 7200 }),
      refreshToken: 'rt-1',
      sessionKey: SESSION_KEY,
      userName: 'tester',
    })
    const material = {
      aesKey: AES_KEY,
      hkdfInfo: 'walnut-admin-api-sign-v1',
    }
    let signMaterialCalls = 0
    const signing: MobileSigningPort = {
      ensureSignMaterial: async () => {
        signMaterialCalls += 1
        return material
      },
      peekSignMaterial: () => material,
      invalidateSignMaterial: async () => undefined,
      recoverCrypto: async () => false,
    }
    const cleared: string[] = []
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      signing,
      sessionKeyStorage: createMemoryStorage(),
      sessionKeyCryptoMode: 'pure-js',
      language: () => 'zh_CN',
      now: () => clock.now,
      onSessionCleared: (reason) => {
        cleared.push(reason)
      },
    })
    return { client, store, cleared, signMaterialCalls: () => signMaterialCalls }
  }

  it('rotate 成功 → 宽限内 40127 rotation_in_progress 不清会话、旧 active key 仍签 → 宽限后 rotate 成功', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    const k1 = state.active?.kid ?? ''
    expect(k1).toMatch(/^sk1-/)

    // 1) 首轮 rotate：基准 active key（K1）预签 + sign:'none' → 不进入 manager signer（防死锁）。
    const first = await env.client.rotateSessionKey()
    expect(first.previousKid).toBe(k1)
    expect(first.kid).not.toBe(k1)
    const k2 = first.kid
    expect(state.active?.kid).toBe(k2)
    expect(state.retired?.kid).toBe(k1)
    expect(state.rotateOk).toBe(1)
    expect((await env.client.sessionKeyDiagnose()).activeKid).toBe(k2)
    // 宽限内的 retireAt 按注入时钟计算。
    expect(first.previousRetireAt).toBe(clock.now + GRACE_MS)
    // 生命周期请求走「基准 active key（K1）预签 + sign:'none'」：未进入一般签名路径
    // （否则会先 ensureSignMaterial + manager signer → 死锁）。
    const rotateCall = requests.find(
      (item) => item.method === 'POST' && item.url === `/w/v1${AuthRoutes.SESSION_KEY_ROTATE}`,
    )!
    expect(header(rotateCall.headers, 'x-sign-version')).toBe('3')
    expect(parseSignV3Envelope(header(rotateCall.headers, 'x-sign'))?.kid).toBe(k1)
    expect(env.signMaterialCalls()).toBe(0)

    // 2) 宽限内再 rotate → challenge(rotate) 40127 rotation_in_progress → SDK 回滚候选并抛
    //    `rotation-in-progress`（retryable）；请求层不再把它当 terminal。
    await expect(env.client.rotateSessionKey()).rejects.toMatchObject({
      code: 'rotation-in-progress',
      serverCode: 40127,
      retryable: true,
    })
    expect(state.rotateInProgressRejects).toBe(1)
    // 不清会话 / 不触发 onSessionCleared / 本地 active 不变（旧 active key = K2）。
    expect(env.cleared).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
    expect((await env.client.sessionKeyDiagnose()).activeKid).toBe(k2)
    await tick()
    expect((await env.client.sessionKeyDiagnose()).activeKid).toBe(k2)

    // 3) 旧 active key（K2）仍能签业务 v3；服务端用 K2 验签通过。
    await expect(env.client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    expect(state.lastVerifiedKid).toBe(k2)
    expect(state.verifiedRequests.at(-1)).toEqual({ kid: k2, path: '/system/user/me' })

    // 4) 宽限（120s）过后再 rotate → 成功，K2→K3。
    clock.now += GRACE_MS + 1
    const third = await env.client.rotateSessionKey()
    expect(third.previousKid).toBe(k2)
    expect(third.kid).not.toBe(k2)
    expect(state.active?.kid).toBe(third.kid)
    expect(state.retired?.kid).toBe(k2)
    expect(state.rotateOk).toBe(2)
    expect((await env.client.sessionKeyDiagnose()).activeKid).toBe(third.kid)
    await expect(env.client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    expect(state.lastVerifiedKid).toBe(third.kid)
    // 全程无会话清理 / 无 v2 signer 调用。
    expect(env.cleared).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
  }, 30_000)

  it('对照：rotate 遇到非 rotation 的 40127（key_state_revoked）仍 terminal → 清会话回登录', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    state.rejectChallengeRotate40127Reason = 'key_state_revoked'
    await expect(env.client.rotateSessionKey()).rejects.toThrow()
    // 请求层 40127 非 rotation → terminal（endReason=session-key-revoked）→ 清会话 + onSessionCleared。
    expect(env.store.getSession()).toBeNull()
    expect(env.cleared).toEqual(['expired'])
    expect(state.rotateOk).toBe(0)
    await tick()
    expect((await env.client.sessionKeyDiagnose()).sid).toBeNull()
  }, 30_000)
})
