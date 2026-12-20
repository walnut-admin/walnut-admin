import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { MobileSigningPort } from '@/crypto/mobile-crypto-session'
import type { MobileSignVersionPreference } from '@/crypto/session-key/session'
import type { KeyValueStorage } from '@/session/storage'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { AuthRoutes } from '@walnut/contract'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { buildResponseSignRaw, deriveResponseSignKey } from '@walnut/request/response-sign'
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
import { createFetchHttpClient } from '../fetch-client'

/**
 * mobile-app Sign v3 请求层端到端集成（真实 fetch + 本地 HTTP fake backend + 真实 P-256）：
 * - fake backend 用真实 ECDSA 独立验签 v3 canonical（path/query/body/content-type/ticket/sid/UA）
 *   并真实验 PoP；响应签按 v2 HMAC kResp 签发；
 * - 覆盖：40125 sessionKeyHeal → 登记 → v3 重放；40126 resign；40129 signVersionFallback（auto 切 v2 /
 *   force=3 不回退）；40127 terminal 清会话；v3 响应签验签 + 缺头/篡改 fail-closed；refresh 同 sid
 *   不换 key；登出已签名 revoke。
 * - 设备 RSA / v2 材料用 fake MobileSigningPort（真实 RSA 见 runtime.test.ts）；v3 P-256 全真实。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

const SID = 'e'.repeat(32)
const DEVICE_ID = `d1_${'e'.repeat(32)}`
const AES_KEY = 'v3-http-flow-aes-key-0123456789'
const SESSION_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')
const HKDF_INFO = 'walnut-admin-api-sign-v1'
const UA = 'walnut-miniapp'

function makeAccessToken(sid: string, expSeconds = Math.floor(Date.now() / 1000) + 3600): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    userId: 'user-1',
    userName: 'tester',
    sid,
    realm: 'app',
    ct: 'mobile-app',
    mfaSetup: false,
    mfaVerified: false,
    exp: expSeconds,
  })}.sig`
}

type HeaderBag = IncomingMessage['headers']

function header(headers: HeaderBag, name: string): string {
  const value = headers[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? (value[0] ?? '') : ''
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

interface ChallengeState {
  challengeId: string
  challenge: string
  sid: string
  userId: string
  deviceId: string
  issuedAt: number
  expiresAt: number
  used: boolean
}

interface ServerState {
  mode: 'required' | 'off'
  registered: {
    sid: string
    kid: string
    spki: string
    fp: string
    state: 'active' | 'revoked'
  } | null
  challenges: Map<string, ChallengeState>
  usedNonces: Set<string>
  challengeCalls: number
  registerCalls: number
  statusCalls: number
  revokeCalls: number
  verifiedV3: { kid: string; nonce: string; raw: string }[]
  omitResponseSignOnce: boolean
  tamperResponseSignOnce: boolean
  force40126Once: boolean
  force40127Once: boolean
  /** 模拟旧 Round11 服务端：所有 v3 请求 → 40112；status 路由 404；v2 双因子照常接受。 */
  oldServer: boolean
  /** 下一次已签名业务请求（v3）返回 40112（新服务端 40112 → required 不降级用）。 */
  force40112Once: boolean
  /** 前 N 次 register 返回 40128（challenge 重试验证）。 */
  register40128Remaining: number
  /** 非空 → register 返回 40127 + 该 reason。 */
  registerRejectReason: string | null
}

function createInitialState(): ServerState {
  return {
    mode: 'required',
    registered: null,
    challenges: new Map(),
    usedNonces: new Set(),
    challengeCalls: 0,
    registerCalls: 0,
    statusCalls: 0,
    revokeCalls: 0,
    verifiedV3: [],
    omitResponseSignOnce: false,
    tamperResponseSignOnce: false,
    force40126Once: false,
    force40127Once: false,
    oldServer: false,
    force40112Once: false,
    register40128Remaining: 0,
    registerRejectReason: null,
  }
}

describe('mobile Sign v3 · 请求层端到端（真实 fetch + 真实 P-256 + 本地 HTTP fake backend）', () => {
  let server: Server
  let baseURL = ''
  let state: ServerState = createInitialState()
  let requests: RecordedRequest[] = []

  function sendJson(res: ServerResponse, body: unknown, status = 200): void {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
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
    if (state.mode === 'off') return { mode: 'off', accepted: [2], recommended: 2, required: false }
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

  async function verifyV3(
    record: RecordedRequest,
  ): Promise<{ ok: true } | { ok: false; code: number; reason: string }> {
    const envelope = parseSignV3Envelope(header(record.headers, 'x-sign'))
    if (envelope === null) return { ok: false, code: 40126, reason: 'envelope_invalid' }
    if (state.registered === null || state.registered.state !== 'active') {
      return { ok: false, code: 40126, reason: 'unknown_kid' }
    }
    if (envelope.kid !== state.registered.kid)
      return { ok: false, code: 40126, reason: 'unknown_kid' }

    const timestamp = Number(header(record.headers, 'x-timestamp'))
    if (!Number.isSafeInteger(timestamp))
      return { ok: false, code: 40126, reason: 'timestamp_invalid' }
    const skew = Date.now() - timestamp
    if (skew > 120_000 || skew < -60_000)
      return { ok: false, code: 40126, reason: 'timestamp_out_of_window' }

    const nonce = header(record.headers, 'x-nonce')
    if (!/^[0-9a-f]{32}$/.test(nonce)) return { ok: false, code: 40126, reason: 'nonce_invalid' }
    if (state.usedNonces.has(nonce)) return { ok: false, code: 40126, reason: 'nonce_replay' }

    const sid = sidFromAuthorization(record)
    if (sid === null || sid !== state.registered.sid)
      return { ok: false, code: 40126, reason: 'sid_mismatch' }

    const parsed = new URL(record.url, 'http://localhost')
    const path = parsed.pathname.replace(/^\/w\/v1/, '')
    const query = parsed.search === '' ? undefined : parsed.search.slice(1)
    const rawContentType = header(record.headers, 'content-type')
    const contentType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? ''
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
    const verified = await verifyP256Sha256(state.registered.spki, raw, envelope.signature)
    if (!verified) return { ok: false, code: 40126, reason: 'signature_invalid' }
    state.usedNonces.add(nonce)
    state.verifiedV3.push({ kid: envelope.kid, nonce, raw })
    return { ok: true }
  }

  /** 已登录业务请求：v3 真实验签；v2 仅在非 required 模式接受（fake v2 签名，不验 HMAC）。 */
  async function checkSigned(
    record: RecordedRequest,
  ): Promise<{ ok: true } | { ok: false; code: number; reason?: string }> {
    const version = header(record.headers, 'x-sign-version')
    if (version === '2') {
      if (state.mode === 'required' && !state.oldServer) {
        return { ok: false, code: 40125, reason: 'v3_required' }
      }
      return { ok: true }
    }
    if (version !== '3') return { ok: false, code: 40125, reason: 'session_required' }
    if (state.oldServer) return { ok: false, code: 40112, reason: 'signature_invalid' }
    if (state.force40112Once) {
      state.force40112Once = false
      return { ok: false, code: 40112, reason: 'signature_invalid' }
    }
    if (state.force40126Once) {
      state.force40126Once = false
      return { ok: false, code: 40126, reason: 'signature_invalid' }
    }
    if (state.force40127Once) {
      state.force40127Once = false
      return { ok: false, code: 40127, reason: 'key_state_revoked' }
    }
    if (state.mode === 'off') return { ok: false, code: 40129, reason: 'v3_disabled' }
    return await verifyV3(record)
  }

  function responseSignHeader(record: RecordedRequest, text: string): string | null {
    if (state.registered === null || state.registered.state !== 'active') return null
    const nonce = header(record.headers, 'x-nonce')
    if (nonce === '') return null
    const epoch = Math.floor(Date.now() / (12 * 60 * 60 * 1000))
    const key = Buffer.from(deriveResponseSignKey(SESSION_KEY, AES_KEY, epoch))
    const bodyHash = createHash('sha256').update(text, 'utf8').digest('hex')
    const raw = buildResponseSignRaw({ requestNonce: nonce, status: 200, bodySha256Hex: bodyHash })
    const hmac = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
    return `v2.e${epoch}.${hmac}`
  }

  /** 成功信封；`signResponse` 用于白名单端点（v2 响应签 / 缺头 / 篡改开关）。 */
  function sendSuccess(
    res: ServerResponse,
    record: RecordedRequest,
    data: unknown,
    options: { signResponse?: boolean } = {},
  ): void {
    const text = JSON.stringify({ code: 20000, msg: 'ok', data })
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (options.signResponse === true) {
      let signature = responseSignHeader(record, text)
      if (state.omitResponseSignOnce) {
        state.omitResponseSignOnce = false
        signature = null
      } else if (state.tamperResponseSignOnce) {
        state.tamperResponseSignOnce = false
        if (signature !== null) {
          const last = signature.endsWith('0') ? '1' : '0'
          signature = `${signature.slice(0, -1)}${last}`
        }
      }
      if (signature !== null) headers['X-Response-Sign'] = signature
    }
    res.writeHead(200, headers)
    res.end(text)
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

      // ---- Sign v3 session-key 生命周期（SignFree challenge/register/status；DELETE 已签名）----
      if (record.method === 'POST' && path === `/w/v1${AuthRoutes.SESSION_KEY_CHALLENGE}`) {
        state.challengeCalls += 1
        if (state.mode === 'off') {
          sendError(res, 40129, 'v3_disabled')
          return
        }
        if (state.registered !== null && state.registered.state === 'active') {
          sendError(res, 40127, 'already_registered')
          return
        }
        const sid = sidFromAuthorization(record)
        if (sid === null) {
          sendError(res, 40101)
          return
        }
        const now = Date.now()
        const created: ChallengeState = {
          challengeId: `sc_${randomBytes(16).toString('hex')}`,
          challenge: randomBytes(32).toString('base64url'),
          sid,
          userId: 'user-1',
          deviceId: DEVICE_ID,
          issuedAt: now,
          expiresAt: now + 120_000,
          used: false,
        }
        state.challenges.set(created.challengeId, created)
        sendSuccess(res, record, {
          challengeId: created.challengeId,
          challenge: created.challenge,
          purpose: 'register',
          sid: created.sid,
          userId: created.userId,
          deviceId: created.deviceId,
          issuedAt: created.issuedAt,
          expiresAt: created.expiresAt,
        })
        return
      }

      if (record.method === 'POST' && path === `/w/v1${AuthRoutes.SESSION_KEY_REGISTER}`) {
        state.registerCalls += 1
        if (state.mode === 'off') {
          sendError(res, 40129, 'v3_disabled')
          return
        }
        if (state.register40128Remaining > 0) {
          state.register40128Remaining -= 1
          sendError(res, 40128, 'pop_invalid')
          return
        }
        if (state.registerRejectReason !== null) {
          sendError(res, 40127, state.registerRejectReason)
          return
        }
        const payload = body as {
          challengeId: string
          kid: string
          alg: string
          publicKey: string
          signature: string
        }
        const challenge = state.challenges.get(payload.challengeId)
        if (challenge === undefined || challenge.used) {
          sendError(res, 40128, 'challenge_invalid')
          return
        }
        challenge.used = true
        if (challenge.sid !== sidFromAuthorization(record)) {
          sendError(res, 40128, 'challenge_binding_mismatch')
          return
        }
        if (payload.alg !== 'ES256' || payload.kid !== sessionKeyKidForSpki(payload.publicKey)) {
          sendError(res, 40128, 'kid_mismatch')
          return
        }
        const fp = sessionKeyFingerprint(payload.publicKey)
        const popRaw = buildSessionKeyPopRaw({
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
        const popOk = await verifyP256Sha256(payload.publicKey, popRaw, payload.signature)
        if (!popOk) {
          sendError(res, 40128, 'pop_invalid')
          return
        }
        state.registered = {
          sid: challenge.sid,
          kid: payload.kid,
          spki: payload.publicKey,
          fp,
          state: 'active',
        }
        sendSuccess(res, record, {
          sid: challenge.sid,
          kid: payload.kid,
          alg: 'ES256',
          state: 'active',
          registeredAt: Date.now(),
        })
        return
      }

      if (record.method === 'GET' && path === `/w/v1${AuthRoutes.SESSION_KEY_STATUS}`) {
        state.statusCalls += 1
        // 旧服务端（Round11）没有 `/auth/session-key/status` 路由。
        if (state.oldServer) {
          sendJson(res, { code: 40400, msg: 'not found', data: null }, 404)
          return
        }
        const key =
          state.registered === null
            ? {
                state: 'none',
                activeKid: null,
                alg: null,
                registeredAt: null,
                previousKid: null,
                previousRetireAt: null,
              }
            : {
                state: state.registered.state,
                activeKid: state.registered.state === 'active' ? state.registered.kid : null,
                alg: 'ES256',
                registeredAt: 1,
                previousKid: null,
                previousRetireAt: null,
              }
        sendSuccess(res, record, {
          key,
          registration: { allowed: true, reason: 'fresh_login_ok' },
          signVersions: capability(),
        })
        return
      }

      if (record.method === 'DELETE' && path === `/w/v1${AuthRoutes.SESSION_KEY}`) {
        const signed = await checkSigned(record)
        if (!signed.ok) {
          sendError(res, signed.code, signed.reason)
          return
        }
        state.revokeCalls += 1
        if (state.registered !== null) state.registered = { ...state.registered, state: 'revoked' }
        sendSuccess(res, record, true)
        return
      }

      // ---- 已登录业务端点（v3 验签；非 white 端点不签响应）----
      if (record.method === 'GET' && path === '/w/v1/system/user/me') {
        const signed = await checkSigned(record)
        if (!signed.ok) {
          sendError(res, signed.code, signed.reason)
          return
        }
        sendSuccess(res, record, { id: 'u1', userName: 'tester' })
        return
      }

      // 非白名单路径（`/auth/example` 不命中 response-sign 白名单，避免和响应签断言耦合）。
      if (record.method === 'POST' && path === '/w/v1/auth/example') {
        const signed = await checkSigned(record)
        if (!signed.ok) {
          sendError(res, signed.code, signed.reason)
          return
        }
        sendSuccess(res, record, { echoed: body })
        return
      }

      // 白名单端点（`/system/user/lock`）：成功响应必须带 v2 `X-Response-Sign`（kResp 仍 HMAC）。
      if (record.method === 'GET' && path === '/w/v1/system/user/lock') {
        const signed = await checkSigned(record)
        if (!signed.ok) {
          sendError(res, signed.code, signed.reason)
          return
        }
        sendSuccess(res, record, { locked: false }, { signResponse: true })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/refresh') {
        const refreshToken = (body as { refreshToken?: string } | undefined)?.refreshToken ?? ''
        if (refreshToken === '') {
          sendError(res, 40101)
          return
        }
        sendSuccess(res, record, {
          accessToken: makeAccessToken(SID),
          refreshToken: `rt-next-${refreshToken}`,
          clientType: 'mobile-app',
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/signout') {
        sendSuccess(res, record, true)
        return
      }

      sendJson(
        res,
        { code: 40400, msg: `unhandled ${record.method} ${record.url}`, data: null },
        404,
      )
    })

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('fake server did not bind')
    baseURL = `http://127.0.0.1:${address.port}/w/v1`
  })

  beforeEach(() => {
    state = createInitialState()
    requests = []
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)))
    })
  })

  interface ClientEnv {
    client: ReturnType<typeof createFetchHttpClient>
    store: ReturnType<typeof createSessionStore>
    keyStorage: KeyValueStorage
    cleared: string[]
    v2SignCalls: () => number
    invalidateCalls: () => number
  }

  function setup(options: { preference?: MobileSignVersionPreference } = {}): ClientEnv {
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    store.setDeviceId(DEVICE_ID)
    store.setSession({
      accessToken: makeAccessToken(SID),
      refreshToken: 'rt-1',
      sessionKey: SESSION_KEY,
      userName: 'tester',
    })
    const material = { aesKey: AES_KEY, hkdfInfo: HKDF_INFO }
    let v2SignCalls = 0
    let invalidateCalls = 0
    const signing: MobileSigningPort = {
      ensureSignMaterial: async () => material,
      peekSignMaterial: () => material,
      invalidateSignMaterial: async () => {
        invalidateCalls += 1
      },
      sign: async () => {
        v2SignCalls += 1
        const epoch = Math.floor(Date.now() / (12 * 60 * 60 * 1000))
        return {
          'X-Sign-Version': '2',
          'X-Sign': `v2.e${epoch}.${'a'.repeat(64)}`,
          'X-Timestamp': String(Date.now()),
          'X-Nonce': randomBytes(16).toString('hex'),
        }
      },
      recoverCrypto: async () => false,
    }
    const keyStorage = createMemoryStorage()
    const cleared: string[] = []
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      signing,
      sessionKeyStorage: keyStorage,
      // Node 无 IDB → 用真实 pure-js P-256 + 安全存储外观（与 Android WebCrypto 不可用同路径）。
      sessionKeyCryptoMode: 'pure-js',
      ...(options.preference === undefined ? {} : { signVersionPreference: options.preference }),
      language: () => 'zh_CN',
      onSessionCleared: (reason) => {
        cleared.push(reason)
      },
    })
    return {
      client,
      store,
      keyStorage,
      cleared,
      v2SignCalls: () => v2SignCalls,
      invalidateCalls: () => invalidateCalls,
    }
  }

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 25))

  function storedKeySids(keyStorage: KeyValueStorage): string[] {
    const raw = keyStorage.getItem('WALNUT_MOBILE_APP_SESSION_KEYS')
    if (raw === null || raw === '') return []
    try {
      const parsed = JSON.parse(raw) as { records?: Record<string, unknown> }
      return Object.keys(parsed.records ?? {})
    } catch {
      return []
    }
  }

  it('登录 ensure 后已登录请求切 v3：真实 ECDSA 验签通过（GET / POST+query+JSON body / UA=walnut-miniapp）', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    expect(state.challengeCalls).toBe(1)
    expect(state.registerCalls).toBe(1)
    expect(state.registered?.state).toBe('active')

    await expect(env.client.get<{ id: string }>({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    const meCall = requests.find((item) => item.url === '/w/v1/system/user/me')!
    expect(header(meCall.headers, 'x-sign-version')).toBe('3')
    expect(header(meCall.headers, 'x-sign')).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(header(meCall.headers, 'x-timestamp')).toMatch(/^\d+$/)
    expect(header(meCall.headers, 'x-nonce')).toMatch(/^[0-9a-f]{32}$/)
    expect(header(meCall.headers, 'x-sign-mode')).toBe('')
    expect(header(meCall.headers, 'x-sign-key-id')).toBe('')
    expect(header(meCall.headers, 'x-device-id')).toBe(DEVICE_ID)
    expect(header(meCall.headers, 'cookie')).toBe('')
    expect(state.verifiedV3).toHaveLength(1)
    expect(state.verifiedV3[0]!.raw).toContain('walnut-miniapp')

    // POST + query + JSON body：canonical 必须绑定真实 wire query / body hash（server 已验签通过）。
    const note = await env.client.post<{ echoed: unknown }>({
      url: '/auth/example?x=1&y=%E4%B8%AD',
      data: { hello: '世界', n: 1 },
    })
    expect(note).toEqual({ echoed: { hello: '世界', n: 1 } })
    expect(state.verifiedV3).toHaveLength(2)
    const noteRaw = state.verifiedV3[1]!.raw
    expect(noteRaw).toContain('/auth/example')
    expect(noteRaw).toContain('x=1&y=%E4%B8%AD')
    expect(noteRaw).toContain('application/json')
    const noteCall = requests.find((item) => item.url.startsWith('/w/v1/auth/example'))!
    expect(header(noteCall.headers, 'x-sign-version')).toBe('3')

    // `params` 由 fetch adapter 先序列化进 wire query 再签名 → canonical 与线上 URL 逐字节一致。
    await env.client.get({ url: '/system/user/me', params: { page: 1, q: '中' } })
    expect(state.verifiedV3).toHaveLength(3)
    expect(state.verifiedV3[2]!.raw).toContain('page=1&q=%E4%B8%AD')

    // 3 次 v3 请求（POST + params + 首次 GET）共用同一 kid。
    expect(new Set(state.verifiedV3.map((item) => item.kid)).size).toBe(1)
  }, 30_000)

  it('响应签 v2 兼容：v3 请求上下文的 X-Response-Sign 能验过；缺头 / 篡改 → 40099 response-signature fail-closed 且保留会话', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    const lockCall = { url: '/system/user/lock' }
    await expect(env.client.get(lockCall)).resolves.toEqual({ locked: false })
    expect(state.verifiedV3).toHaveLength(1)
    const lockRequest = requests.find((item) => item.url === '/w/v1/system/user/lock')!
    expect(header(lockRequest.headers, 'x-sign-version')).toBe('3')
    expect(header(lockRequest.headers, 'x-nonce')).toMatch(/^[0-9a-f]{32}$/)

    // 服务端漏签白名单响应 → v3 上下文也必须 fail-closed（共享 verifier 只看 requestSignV2，这里补齐）。
    state.omitResponseSignOnce = true
    await expect(env.client.get(lockCall)).rejects.toMatchObject({
      code: 40099,
      kind: 'response-signature',
    })
    expect(env.store.getSession()).not.toBeNull()
    expect(state.verifiedV3).toHaveLength(2)

    // 响应签被篡改 → 验签失败（40099），不重试、不清态。
    state.tamperResponseSignOnce = true
    await expect(env.client.get(lockCall)).rejects.toMatchObject({
      code: 40099,
      kind: 'response-signature',
    })
    expect(env.store.getSession()).not.toBeNull()
    expect(state.verifiedV3).toHaveLength(3)

    // 之后仍可正常验签成功（会话 / 材料未被破坏）。
    await expect(env.client.get(lockCall)).resolves.toEqual({ locked: false })
    expect(state.verifiedV3).toHaveLength(4)
    expect(state.challengeCalls).toBe(1)
    expect(env.cleared).toEqual([])
  }, 30_000)

  it('40125 → sessionKeyHeal：无本地 key 的 required 会话先走 v2 → 40125 → ensure 登记 → v3 重放成功', async () => {
    const env = setup()
    // 不调用 ensureAfterLogin：模拟旧会话 / 丢本地记录、服务端 required。
    await expect(env.client.get<{ id: string }>({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    expect(env.v2SignCalls()).toBe(1)
    expect(state.challengeCalls).toBe(1)
    expect(state.registerCalls).toBe(1)
    expect(state.registered?.state).toBe('active')
    const meCalls = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(meCalls).toHaveLength(2)
    expect(header(meCalls[0]!.headers, 'x-sign-version')).toBe('2')
    expect(header(meCalls[1]!.headers, 'x-sign-version')).toBe('3')
    expect(state.verifiedV3).toHaveLength(1)
    expect(env.cleared).toEqual([])
    expect(env.store.getSession()).not.toBeNull()
  }, 30_000)

  it('40128 → ensure 内换 challenge 重试一次：首次 register 被拒后仍登记成功（不丢 pending key）', async () => {
    const env = setup()
    state.register40128Remaining = 1
    await expect(env.client.ensureSessionKeyAfterLogin()).resolves.toBeUndefined()
    expect(state.challengeCalls).toBe(2)
    expect(state.registerCalls).toBe(2)
    expect(state.registered?.state).toBe('active')
    const me = await env.client.get<{ id: string }>({ url: '/system/user/me' })
    expect(me).toEqual({ id: 'u1', userName: 'tester' })
    expect(state.verifiedV3).toHaveLength(1)
    expect(env.cleared).toEqual([])
  }, 30_000)

  it('40125 heal 登记被拒（40127 非 fresh）：清会话回登录、不重放业务请求、不伪造已登录', async () => {
    const env = setup()
    state.registerRejectReason = 'register_not_fresh'
    await expect(env.client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40125,
    })
    expect(env.store.getSession()).toBeNull()
    expect(env.cleared).toEqual(['expired'])
    expect(state.challengeCalls).toBe(1)
    expect(state.registerCalls).toBe(1)
    expect(state.registered).toBeNull()
    await tick()
    expect(storedKeySids(env.keyStorage)).toEqual([])
    // 只发过最初那条 v2 业务请求（40125 后没有重放）。
    expect(requests.filter((item) => item.url === '/w/v1/system/user/me')).toHaveLength(1)
  }, 30_000)

  it('40126 → resign：同 kid 用新 timestamp + 新 nonce 只重签一次（不换 key / 不清会话 / 不重取材料）', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    state.force40126Once = true
    await expect(env.client.get<{ id: string }>({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    const meCalls = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(meCalls).toHaveLength(2)
    for (const call of meCalls) {
      expect(header(call.headers, 'x-sign-version')).toBe('3')
    }
    const nonce1 = header(meCalls[0]!.headers, 'x-nonce')
    const nonce2 = header(meCalls[1]!.headers, 'x-nonce')
    expect(nonce1).not.toBe(nonce2)
    expect(header(meCalls[0]!.headers, 'x-sign')).not.toBe(header(meCalls[1]!.headers, 'x-sign'))
    expect(parseSignV3Envelope(header(meCalls[0]!.headers, 'x-sign'))?.kid).toBe(
      parseSignV3Envelope(header(meCalls[1]!.headers, 'x-sign'))?.kid,
    )
    expect(state.challengeCalls).toBe(1)
    expect(state.registerCalls).toBe(1)
    expect(state.verifiedV3).toHaveLength(1)
    expect(env.store.getSession()).not.toBeNull()
    expect(env.cleared).toEqual([])
  }, 30_000)

  it('40129 → signVersionFallback（auto）：查 status（off）→ 切 v2 重放一次；后续请求走 v2；force=3 不回退', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    state.mode = 'off'
    await expect(env.client.get<{ id: string }>({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    expect(state.statusCalls).toBe(1)
    const meCalls = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(meCalls).toHaveLength(2)
    expect(header(meCalls[0]!.headers, 'x-sign-version')).toBe('3')
    expect(header(meCalls[1]!.headers, 'x-sign-version')).toBe('2')
    expect(env.v2SignCalls()).toBe(1)

    // 回退态覆盖后续请求：直接 v2，不再发 v3。
    await env.client.get({ url: '/system/user/me' })
    const after = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(after).toHaveLength(3)
    expect(header(after[2]!.headers, 'x-sign-version')).toBe('2')
    expect(state.statusCalls).toBe(1)
    expect(state.challengeCalls).toBe(1)

    // force=3：40129 不允许回退（fallbackToV2 → false）→ 抛 40129，不清会话。
    state.mode = 'required'
    state.registered = null
    state.challenges.clear()
    state.usedNonces.clear()
    const forced = setup({ preference: 3 })
    await forced.client.ensureSessionKeyAfterLogin()
    state.mode = 'off'
    await expect(forced.client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40129,
    })
    expect(forced.store.getSession()).not.toBeNull()
    expect(forced.cleared).toEqual([])
  }, 30_000)

  it('v3R-06 40112 旧服务端：v3 请求 40112 → status 404 → auto 粘性切 v2 重放成功；不失效材料/不清会话/后续直接 v2', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    state.oldServer = true
    await expect(env.client.get<{ id: string }>({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    const meCalls = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(meCalls).toHaveLength(2)
    expect(header(meCalls[0]!.headers, 'x-sign-version')).toBe('3')
    expect(header(meCalls[1]!.headers, 'x-sign-version')).toBe('2')
    expect(env.v2SignCalls()).toBe(1)
    // 不先 invalidate / 清签名材料、不清会话、无 onSessionCleared。
    expect(env.invalidateCalls()).toBe(0)
    expect(env.store.getSession()).not.toBeNull()
    expect(env.cleared).toEqual([])
    expect(state.statusCalls).toBe(1)
    // status 探针是 SignFree（不带任何签名头）→ 旧服务端只会 404，不会再触发 40112 递归。
    const statusCall = requests.find(
      (item) => item.method === 'GET' && item.url === `/w/v1${AuthRoutes.SESSION_KEY_STATUS}`,
    )!
    expect(header(statusCall.headers, 'x-sign')).toBe('')
    expect(header(statusCall.headers, 'x-sign-version')).toBe('')
    expect(header(statusCall.headers, 'x-nonce')).toBe('')

    // 粘性：后续请求直接 v2，不再发 v3、也不再探测 status。
    await env.client.get({ url: '/system/user/me' })
    const after = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(after).toHaveLength(3)
    expect(header(after[2]!.headers, 'x-sign-version')).toBe('2')
    expect(state.statusCalls).toBe(1)
    expect(env.v2SignCalls()).toBe(2)
  }, 30_000)

  it('v3R-06 40112 required 不降级：status=required → fallback false，保留 40112、不清会话/不重放/不失效材料', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    state.force40112Once = true
    await expect(env.client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40112,
    })
    expect(env.v2SignCalls()).toBe(0)
    expect(env.invalidateCalls()).toBe(0)
    expect(env.store.getSession()).not.toBeNull()
    expect(env.cleared).toEqual([])
    expect(state.statusCalls).toBe(1)
    // status 探针也是 SignFree。
    const statusCall = requests.find(
      (item) => item.method === 'GET' && item.url === `/w/v1${AuthRoutes.SESSION_KEY_STATUS}`,
    )!
    expect(header(statusCall.headers, 'x-sign')).toBe('')
    const meCalls = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(meCalls).toHaveLength(1)
    expect(header(meCalls[0]!.headers, 'x-sign-version')).toBe('3')

    // 一次性 40112；下一次 v3 正常成功（未粘性回退）。
    await expect(env.client.get<{ id: string }>({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'tester',
    })
    const after = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(after).toHaveLength(2)
    expect(header(after[1]!.headers, 'x-sign-version')).toBe('3')
  }, 30_000)

  it('40127 → terminal：清会话（session-key-revoked → onSessionCleared expired）+ 清本地 key，不重放', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    state.force40127Once = true
    await expect(env.client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40127,
      sessionEnded: true,
    })
    expect(env.store.getSession()).toBeNull()
    expect(env.cleared).toEqual(['expired'])
    expect(requests.filter((item) => item.url === '/w/v1/system/user/me')).toHaveLength(1)
    await tick()
    expect(storedKeySids(env.keyStorage)).toEqual([])
    await expect(env.client.sessionKeyDiagnose()).resolves.toMatchObject({
      sid: null,
      activeKid: null,
    })
  }, 30_000)

  it('refresh 同 sid 不换 key：刷新后 v3 仍用同一 kid，不重新 challenge / register', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    await env.client.get({ url: '/system/user/me' })
    const kidBefore = parseSignV3Envelope(
      header(requests.find((item) => item.url === '/w/v1/system/user/me')!.headers, 'x-sign'),
    )?.kid
    await env.client.refresh()
    expect(env.store.getSession()?.refreshToken).toBe('rt-next-rt-1')
    // 同一 sid：session key 记录 / 服务端 active kid 均不变。
    await env.client.get({ url: '/system/user/me' })
    const meCalls = requests.filter((item) => item.url === '/w/v1/system/user/me')
    expect(meCalls).toHaveLength(2)
    const kidAfter = parseSignV3Envelope(header(meCalls[1]!.headers, 'x-sign'))?.kid
    expect(kidAfter).toBe(kidBefore)
    expect(state.challengeCalls).toBe(1)
    expect(state.registerCalls).toBe(1)
    expect(state.registered?.kid).toBe(kidAfter)
  }, 30_000)

  it('登出：先 v3 签名 DELETE /auth/session-key（revoke）→ 再撤 RT / 清会话 / 清本地 key；设备 RSA 不受影响', async () => {
    const env = setup()
    await env.client.ensureSessionKeyAfterLogin()
    expect(state.registered?.state).toBe('active')
    await env.client.signout()
    expect(state.revokeCalls).toBe(1)
    expect(state.registered?.state).toBe('revoked')
    expect(env.store.getSession()).toBeNull()
    await tick()
    expect(storedKeySids(env.keyStorage)).toEqual([])
    // DELETE 必须带 v3 签名（服务端验签通过才会计数），且在 signout 之前发出。
    const deleteIndex = requests.findIndex(
      (item) => item.method === 'DELETE' && item.url === `/w/v1${AuthRoutes.SESSION_KEY}`,
    )
    const signoutIndex = requests.findIndex(
      (item) => item.method === 'POST' && item.url === '/w/v1/auth/signout',
    )
    expect(deleteIndex).toBeGreaterThanOrEqual(0)
    expect(signoutIndex).toBeGreaterThan(deleteIndex)
    const deleteCall = requests[deleteIndex]!
    expect(header(deleteCall.headers, 'x-sign-version')).toBe('3')
    expect(state.verifiedV3.length).toBeGreaterThanOrEqual(1)
    await expect(env.client.sessionKeyDiagnose()).resolves.toMatchObject({ activeKid: null })
  }, 30_000)
})
