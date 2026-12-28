import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import {
  constants,
  createCipheriv,
  createHash,
  createHmac,
  hkdfSync,
  publicEncrypt,
  randomBytes,
} from 'node:crypto'
import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDeviceApi } from '@/api/device'
import { createMfaApi } from '@/api/mfa'
import { createOtpApi } from '@/api/otp'
import { createSessionApi } from '@/api/session'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { makeAccessToken } from '@/test-support'
import { resolveMfaVerifyTransition } from '@/views/login/login-flow'
import {
  consumeMobileSessionEndNotice,
  resetMobileSessionEndNoticeForTests,
} from './business/session-end-notice'
import { createFetchHttpClient } from './fetch-client'

/**
 * 真实 fetch + 本地 fake server（无真实后端）的 Round6 mobile 集成：
 * - 真实 WebCrypto 设备 RSA（2048 / OAEP-SHA256）生成 → 落「安全存储」（内存）→ PoP challenge/initial；
 * - `/sign/aes-key` 返回 v1 响应信封（Node crypto 用设备公钥封：RSA-OAEP 60B key|iv|tag + AES-GCM）；
 * - 服务端用 Node `hkdfSync` + `createHmac` 按四端统一 browser-style 规则验签：
 *   裸 64hex X-Sign + X-Timestamp + X-Nonce，raw UA 固定 MINIAPP_SIGN_UA，双因子 HKDF；
 * - 冷启动（新 store / 新 client 读同一存储）仍能用已持久化的设备 RSA 重握手并签名；
 * - AT 过期（optional JWT 被吞成匿名 → 40605）→ 主动 refresh 后重试握手；40112/40012/40113 自愈重放一次。
 * 旧 `/security/sign/miniapp/key` 已彻底删除（不再有调用 / 旧 v1 头）。
 */

const DEVICE_ID = `d1_${'d'.repeat(32)}`
const RUNTIME_EXP_SECONDS = Math.floor(Date.now() / 1000) + 3600
const HKDF_INFO = 'walnut-admin-api-sign-v1'
/** 合法的 base64 32B 会话签名根（与服务端 `randomBytes(32).toString('base64')` 同形）。 */
const SESSION_KEY = Buffer.from('runtime-session-key-0123456789abcdef').toString('base64')

type HeaderBag = IncomingMessage['headers']
type RuntimeAccount = 'alpha' | 'beta'

interface RuntimeRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
  rawBody: string
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function header(headers: HeaderBag, name: string): string {
  const value = headers[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? (value[0] ?? '') : ''
}

function accountFromIdentifier(value: unknown): RuntimeAccount {
  return value === 'admin@example.com' ? 'alpha' : 'beta'
}

const TEST_SID = 'a'.repeat(32)

function issueAccessToken(account: RuntimeAccount, userName?: string): string {
  return makeAccessToken({
    ct: 'mobile-app',
    ...(userName === undefined ? {} : { userName }),
    expSeconds: RUNTIME_EXP_SECONDS,
    sid: TEST_SID,
  })
}

describe('runtime：真实 fetch + 本地 HTTP server + 真实 WebCrypto RSA 握手（无真实后端）', () => {
  let server: Server
  let baseURL: string
  const requests: RuntimeRequest[] = []
  const accountByRefreshToken = new Map<string, RuntimeAccount>()
  const currentRtByAccount = new Map<RuntimeAccount, string>()

  // ---- fake server 的 PoP / aesKey / 验签状态 ----
  let currentAt = ''
  let registeredRsaPem = ''
  let currentAesKey = ''
  const challenges = new Map<
    string,
    { nonce: string; rsaPubKey: string; force: boolean; expiresAt: number }
  >()
  let challengeSeq = 0
  let challengeCalls = 0
  let initialCalls = 0
  let aesKeyCalls = 0
  let failNextSignature = false
  let missingPubKeyOnce = false
  let missingAesKeyOnce = false
  let refreshFailure: {
    code: number
    msg?: string
    meta?: Record<string, unknown>
  } | null = null
  let registeredSessionKid: string | null = null

  /**
   * 响应签名（`X-Response-Sign`，**v3-only**）：与 `@walnut/request/response-sign` 同公式，
   * 对已签名 v3 会话请求的成功信封签发（客户端全路径 fail-closed）。仅当本次请求是 v3 签名信封时签；
   * 响应 kid = `e<floor(X-Timestamp / 12h)>`，raw 绑定 METHOD + 归一化业务 path + nonce + status + bodyHash。
   */
  function signResponseHeader(
    record: RuntimeRequest,
    bodyText: string,
    status = 200,
  ): string | null {
    const sign = header(record.headers, 'x-sign')
    const nonce = header(record.headers, 'x-nonce')
    if (!/^v3\.(?:sk1|pk1)-[\w-]{16}\.[\w-]{86}$/.test(sign)) return null
    const timestamp = Number(header(record.headers, 'x-timestamp'))
    if (!Number.isFinite(timestamp) || nonce === '' || currentAesKey === '') return null
    const epoch = Math.floor(timestamp / (12 * 60 * 60 * 1000))
    const kid = `e${epoch}`
    const sessionKeyHash = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
    const key = Buffer.from(
      hkdfSync(
        'sha256',
        sessionKeyHash,
        Buffer.from(currentAesKey, 'utf8'),
        Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
        32,
      ),
    )
    const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
    const method = record.method.toUpperCase()
    const path = (record.url.split('?')[0] ?? '/').replace(/^\/w\/v1/, '').toLowerCase() || '/'
    const raw =
      `resp-v3\n${Buffer.byteLength(method, 'utf8')}:${method}\n` +
      `${Buffer.byteLength(path, 'utf8')}:${path}\n` +
      `${Buffer.byteLength(nonce, 'utf8')}:${nonce}\n` +
      `${Buffer.byteLength(String(status), 'utf8')}:${status}\n` +
      `${Buffer.byteLength(bodyHash, 'utf8')}:${bodyHash}\n`
    return `v3.${kid}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
  }

  /** 成功信封 + 带签响应（已签名 v3 会话请求；错误壳仍走 `sendJson`，verify-if-present）。 */
  function sendSignedJson(
    res: ServerResponse,
    record: RuntimeRequest,
    body: unknown,
    status = 200,
  ): void {
    const text = JSON.stringify(body)
    const signature = signResponseHeader(record, text, status)
    res.writeHead(status, {
      'Content-Type': 'application/json',
      ...(signature === null ? {} : { 'X-Response-Sign': signature, 'Cache-Control': 'no-store' }),
    })
    res.end(text)
  }

  function resetServerState(): void {
    registeredSessionKid = null
    requests.length = 0
    accountByRefreshToken.clear()
    currentRtByAccount.clear()
    currentAt = ''
    registeredRsaPem = ''
    currentAesKey = ''
    challenges.clear()
    challengeSeq = 0
    challengeCalls = 0
    initialCalls = 0
    aesKeyCalls = 0
    failNextSignature = false
    missingPubKeyOnce = false
    missingAesKeyOnce = false
    refreshFailure = null
  }

  function isAuthedNative(record: RuntimeRequest): boolean {
    return (
      header(record.headers, 'authorization') === `Bearer ${currentAt}` &&
      header(record.headers, 'x-device-id') === DEVICE_ID &&
      header(record.headers, 'x-client-type') === 'mobile-app'
    )
  }

  /**
   * 请求签 v3-only（fake server 只校验形态与窗口；真实 ECDSA 验签在 server / API spec）：
   * X-Sign-Version 只收 3；sk1-/pk1- 信封；X-Timestamp 在窗内；X-Nonce 32 hex；旧头拒绝。
   */
  function verifyBrowserSignature(record: RuntimeRequest): boolean {
    if (
      header(record.headers, 'x-sign-key-id') !== '' ||
      header(record.headers, 'x-sign-mode') !== ''
    ) {
      return false
    }
    if (header(record.headers, 'x-device-id') !== DEVICE_ID) return false
    if (header(record.headers, 'cookie') !== '') return false
    if (header(record.headers, 'x-sign-version') !== '3') return false
    if (!/^v3\.(?:sk1|pk1)-[\w-]{16}\.[\w-]{86}$/.test(header(record.headers, 'x-sign')))
      return false
    const timestamp = Number(header(record.headers, 'x-timestamp'))
    const age = Date.now() - timestamp
    if (!Number.isFinite(timestamp) || age > 120_000 || age < -60_000) return false
    const nonce = header(record.headers, 'x-nonce')
    return /^[0-9a-f]{32}$/.test(nonce)
  }

  /** 用当前已登记的设备公钥封一个 v1 响应信封（`{cipher, key}` → base64(JSON)）。 */
  function sealAesKeyEnvelope(plaintext: string): string {
    const dataKey = randomBytes(32)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv)
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    const blob = Buffer.concat([dataKey, iv, tag])
    const wrapped = publicEncrypt(
      { key: registeredRsaPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      blob,
    )
    return Buffer.from(
      JSON.stringify({ cipher: ct.toString('base64'), key: wrapped.toString('base64') }),
      'utf8',
    ).toString('base64')
  }

  function requireSigned(record: RuntimeRequest, res: ServerResponse): boolean {
    if (header(record.headers, 'authorization') !== `Bearer ${currentAt}`) {
      sendJson(res, { code: 40101, msg: 'access token expired', data: null }, 401)
      return false
    }
    if (!verifyBrowserSignature(record)) {
      sendJson(res, { code: 40112, msg: 'invalid signature', data: null }, 401)
      return false
    }
    return true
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

      const record: RuntimeRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
        rawBody,
      }
      requests.push(record)

      const path = record.url

      if (record.method === 'POST' && path === '/w/v1/system/device/initial') {
        sendJson(res, { code: 20000, msg: 'ok', data: { deviceId: DEVICE_ID } })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/otp/send') {
        sendJson(res, { code: 20000, msg: 'ok', data: true })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/otp/verify') {
        const verifyBody = body as { identifier?: string } | undefined
        const account = accountFromIdentifier(verifyBody?.identifier)
        const refreshToken = `rt-login-${account}`
        accountByRefreshToken.set(refreshToken, account)
        currentRtByAccount.set(account, refreshToken)
        currentAt = issueAccessToken(account, `${account}-user`)
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            accessToken: currentAt,
            refreshToken,
            sessionKey: SESSION_KEY,
            clientType: 'mobile-app',
          },
        })
        return
      }

      // ---- Round6 四端统一 RSA 握手（native：必须有效 AT + x-device-id 绑定）----
      if (record.method === 'POST' && path === '/w/v1/security/sign/challenge') {
        challengeCalls += 1
        if (!isAuthedNative(record)) {
          sendJson(res, { code: 40605, msg: 'device not acceptable', data: null }, 406)
          return
        }
        const payload = body as { rsaPubKey?: string; force?: boolean } | undefined
        if (typeof payload?.rsaPubKey !== 'string' || payload.rsaPubKey === '') {
          sendJson(res, { code: 40099, msg: 'invalid rsaPubKey', data: null }, 400)
          return
        }
        const nonce = randomBytes(24).toString('base64url')
        const challengeId = `ch_${++challengeSeq}_${randomBytes(6).toString('hex')}`
        challenges.set(challengeId, {
          nonce,
          rsaPubKey: payload.rsaPubKey,
          force: payload.force === true,
          expiresAt: Date.now() + 120_000,
        })
        const challenge = publicEncrypt(
          {
            key: payload.rsaPubKey,
            padding: constants.RSA_PKCS1_OAEP_PADDING,
            oaepHash: 'sha256',
          },
          Buffer.from(nonce, 'utf8'),
        ).toString('base64')
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: { challengeId, challenge, expiresAt: Date.now() + 120_000 },
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/security/sign/initial') {
        initialCalls += 1
        if (!isAuthedNative(record)) {
          sendJson(res, { code: 40605, msg: 'device not acceptable', data: null }, 406)
          return
        }
        const payload = body as
          | { rsaPubKey?: string; force?: boolean; challengeId?: string; nonce?: string }
          | undefined
        const challenge =
          payload?.challengeId === undefined ? undefined : challenges.get(payload.challengeId)
        challenges.delete(payload?.challengeId ?? '')
        if (
          challenge === undefined ||
          challenge.expiresAt < Date.now() ||
          challenge.nonce !== payload?.nonce ||
          challenge.rsaPubKey !== payload?.rsaPubKey ||
          challenge.force !== (payload?.force === true) ||
          typeof payload?.rsaPubKey !== 'string'
        ) {
          sendJson(res, { code: 40099, msg: 'invalid proof of possession', data: null }, 400)
          return
        }
        if (registeredRsaPem !== payload.rsaPubKey) {
          registeredRsaPem = payload.rsaPubKey
          currentAesKey = '' // 换钥：旧 aesKey / 签名材料立即失效（force 覆盖）。
        }
        sendJson(res, { code: 20000, msg: 'ok', data: true })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/security/sign/aes-key') {
        aesKeyCalls += 1
        if (!isAuthedNative(record)) {
          sendJson(res, { code: 40605, msg: 'device not acceptable', data: null }, 406)
          return
        }
        if (registeredRsaPem === '') {
          sendJson(res, { code: 40012, msg: 'rsa public key not found', data: null }, 400)
          return
        }
        if (currentAesKey === '') currentAesKey = randomBytes(32).toString('base64url')
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: { aesKey: sealAesKeyEnvelope(currentAesKey), hkdfInfo: HKDF_INFO },
        })
        return
      }

      // ---- 会话 P-256（Sign v3）：真实客户端登录后 ensureSessionKeyAfterLogin 调此处 ----
      if (
        path === '/w/v1/auth/session-key/challenge' ||
        path === '/w/v1/auth/session-key/register' ||
        path === '/w/v1/auth/session-key/status'
      ) {
        if (header(record.headers, 'authorization') !== `Bearer ${currentAt}`) {
          sendJson(res, { code: 40101, msg: 'access token expired', data: null }, 401)
          return
        }
      }
      if (record.method === 'POST' && path === '/w/v1/auth/session-key/challenge') {
        const payload = body as { purpose?: string } | undefined
        const issuedAt = Date.now()
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            challengeId: `sc_${'a'.repeat(32)}`,
            challenge: 'A'.repeat(43),
            purpose: payload?.purpose ?? 'register',
            sid: TEST_SID,
            userId: 'user-1',
            deviceId: DEVICE_ID,
            issuedAt,
            expiresAt: issuedAt + 120_000,
          },
        })
        return
      }
      if (record.method === 'POST' && path === '/w/v1/auth/session-key/register') {
        const payload = body as { kid?: string } | undefined
        registeredSessionKid = typeof payload?.kid === 'string' ? payload.kid : null
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            sid: TEST_SID,
            kid: registeredSessionKid,
            alg: 'ES256',
            state: 'active',
            registeredAt: Date.now(),
          },
        })
        return
      }
      if (record.method === 'GET' && path === '/w/v1/auth/session-key/status') {
        const active = registeredSessionKid !== null
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            key: {
              state: active ? 'active' : 'none',
              activeKid: active ? registeredSessionKid : null,
              alg: active ? 'ES256' : null,
              registeredAt: active ? Date.now() : null,
              previousKid: null,
              previousRetireAt: null,
            },
            registration: active
              ? { allowed: false, reason: 'already_registered' }
              : { allowed: true, reason: 'fresh_login_ok' },
            signVersions: { accepted: [3], recommended: 3, required: true },
          },
        })
        return
      }

      // ---- 已登录业务端点（四端统一 browser-style 双因子验签）----
      if (record.method === 'GET' && path === '/w/v1/system/user/me') {
        if (missingPubKeyOnce) {
          missingPubKeyOnce = false
          registeredRsaPem = ''
          currentAesKey = ''
          sendJson(res, { code: 40012, msg: 'rsa public key not found', data: null }, 400)
          return
        }
        if (missingAesKeyOnce) {
          missingAesKeyOnce = false
          currentAesKey = ''
          sendJson(res, { code: 40113, msg: 'missing aes key', data: null }, 401)
          return
        }
        if (failNextSignature) {
          failNextSignature = false
          sendJson(res, { code: 40112, msg: 'invalid signature', data: null }, 401)
          return
        }
        if (!requireSigned(record, res)) return
        sendSignedJson(res, record, {
          code: 20000,
          msg: 'ok',
          data: { id: 'u1', userName: 'runtime-user' },
        })
        return
      }

      if (record.method === 'GET' && path === '/w/v1/auth/mfa/status') {
        if (!requireSigned(record, res)) return
        sendSignedJson(res, record, {
          code: 20000,
          msg: 'ok',
          data: [{ type: 'totp', enabled: true }],
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/opaque/admin/password/update/start') {
        if (!requireSigned(record, res)) return
        sendSignedJson(res, record, { code: 20000, msg: 'ok', data: { start: 'opaque-start' } })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/system/user/mfa/totp/verify') {
        if (header(record.headers, 'authorization') !== `Bearer ${currentAt}`) {
          sendJson(res, { code: 40101, msg: 'access token expired', data: null }, 401)
          return
        }
        if (!verifyBrowserSignature(record)) {
          sendJson(res, { code: 40112, msg: 'invalid signature', data: null }, 401)
          return
        }
        const auth = header(record.headers, 'authorization')
        const sentJti = header(record.headers, 'x-refresh-token')
        const verifyBody = body as { code?: string; trusted?: boolean } | undefined
        // 入口闸（AuthRefreshEntryGuard）语义：AT 必须带当前 RT jti（原生端走 header）。
        if (
          !auth.startsWith('Bearer ') ||
          sentJti === '' ||
          sentJti !== currentRtByAccount.get('alpha')
        ) {
          sendJson(res, { code: 40102, msg: 'refresh token expired', data: null }, 401)
          return
        }
        if (verifyBody?.code === '000000') {
          // 模拟验证前 RT 行失效（撤销 / 过期）：入口闸回 40102，fetch-client 清态。
          sendJson(res, { code: 40102, msg: 'refresh token expired', data: null }, 401)
          return
        }
        if (verifyBody?.code === '111111') {
          sendJson(res, { code: 40115, msg: 'mfa verify failed', data: null }, 401)
          return
        }
        const rotated = 'rt-mfa-rotated'
        currentRtByAccount.set('alpha', rotated)
        accountByRefreshToken.set(rotated, 'alpha')
        currentAt = issueAccessToken('alpha', 'alpha-user')
        // 白名单端点（/system/user/mfa/totp/verify）的成功响应：带 X-Response-Sign（客户端默认 enforce）。
        sendSignedJson(res, record, {
          code: 20000,
          msg: 'ok',
          data: {
            accessToken: currentAt,
            refreshToken: rotated,
            clientType: 'mobile-app',
          },
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/refresh') {
        if (refreshFailure !== null) {
          sendJson(
            res,
            {
              code: refreshFailure.code,
              msg: refreshFailure.msg ?? 'refresh rejected',
              data: null,
              ...(refreshFailure.meta === undefined ? {} : { meta: refreshFailure.meta }),
            },
            401,
          )
          return
        }
        const refreshToken = (body as { refreshToken?: string } | undefined)?.refreshToken ?? ''
        const account = accountByRefreshToken.get(refreshToken) ?? 'beta'
        const rotated = `rt-rotated-from-${refreshToken || 'none'}`
        accountByRefreshToken.set(rotated, account)
        currentRtByAccount.set(account, rotated)
        currentAt = issueAccessToken(account, `${account}-user`)
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            accessToken: currentAt,
            refreshToken: rotated,
            clientType: 'mobile-app',
          },
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/signout') {
        sendJson(res, { code: 20000, msg: 'ok', data: true })
        return
      }

      sendJson(res, { code: 40400, msg: `unhandled ${record.method} ${path}`, data: null }, 404)
    })

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })

    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('server did not bind a TCP port')
    }
    baseURL = `http://127.0.0.1:${address.port}/w/v1`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)))
    })
  })

  it('账号 A：设备登记 → OTP → 真实 RSA PoP 握手 → 双因子浏览器式签名业务请求 → 冷启动恢复 → refresh → 登出', async () => {
    resetServerState()
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    const keyStorage = createMemoryStorage()
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      sessionKeyStorage: keyStorage,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    const sessionApi = createSessionApi({ client, store, identity })

    await expect(device.ensureRegistered()).resolves.toBe(DEVICE_ID)

    const deviceCall = requests[0]!
    expect(header(deviceCall.headers, 'x-client-type')).toBe('mobile-app')
    expect(header(deviceCall.headers, 'cookie')).toBe('')

    await expect(otp.send({ type: 'email', identifier: 'Admin@Example.com' })).resolves.toBe(true)

    const session = await otp.login({
      type: 'email',
      identifier: 'Admin@Example.com',
      verifyCode: '123456',
    })
    await client.ensureSessionKeyAfterLogin()
    expect(session.userName).toBe('alpha-user')
    expect(store.getSession()).toMatchObject({
      refreshToken: 'rt-login-alpha',
      sessionKey: SESSION_KEY,
    })

    // 登录完成后、第一个业务请求前没有额外预请求（握手在 prepare 内按需触发，3 个端点各 1 次）。
    expect(challengeCalls).toBe(0)
    expect(aesKeyCalls).toBe(0)

    // 杀进程恢复：换一个 store / client 实例读同一份 storage（设备 RSA 已持久化在安全槽）。
    const coldStore = createSessionStore(storage)
    expect(coldStore.getSession()?.refreshToken).toBe('rt-login-alpha')
    const coldClient = createFetchHttpClient({
      baseURL,
      sessionStore: coldStore,
      sessionKeyStorage: keyStorage,
      language: () => 'zh_CN',
    })

    const coldMe = await coldClient.get<{ id: string }>({ url: '/system/user/me' })
    expect(coldMe).toEqual({ id: 'u1', userName: 'runtime-user' })
    const rsaPemAfterColdStart = registeredRsaPem
    expect(rsaPemAfterColdStart).toContain('BEGIN PUBLIC KEY')
    expect(coldStore.getDeviceRsaKey()).toContain('BEGIN PRIVATE KEY')
    expect(challengeCalls).toBe(1)
    expect(initialCalls).toBe(1)
    expect(aesKeyCalls).toBe(1)

    const me = await client.get<{ id: string }>({ url: '/system/user/me' })
    expect(me).toEqual({ id: 'u1', userName: 'runtime-user' })

    // 冷启动复用了同一把设备 RSA：重新握手后服务端登记的公钥没变。
    expect(registeredRsaPem).toBe(rsaPemAfterColdStart)
    expect(challengeCalls).toBe(2)
    expect(aesKeyCalls).toBe(2)

    const meCall = requests.find((request) => request.url === '/w/v1/system/user/me')!
    expect(header(meCall.headers, 'x-sign-mode')).toBe('')
    expect(header(meCall.headers, 'x-sign-key-id')).toBe('')
    expect(header(meCall.headers, 'x-sign')).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(header(meCall.headers, 'x-sign-version')).toBe('3')
    expect(header(meCall.headers, 'x-device-id')).toBe(DEVICE_ID)
    expect(header(meCall.headers, 'x-client-type')).toBe('mobile-app')
    expect(header(meCall.headers, 'cookie')).toBe('')
    expect(header(meCall.headers, 'x-timestamp')).not.toBe('')
    expect(header(meCall.headers, 'x-nonce')).toMatch(/^[0-9a-f]{32}$/)

    // 启动恢复：AT 仍可用 → 不刷新。
    await expect(sessionApi.restore()).resolves.toBe('restored')

    await client.refresh()
    expect(store.getSession()?.refreshToken).toBe('rt-rotated-from-rt-login-alpha')
    const refreshCall = requests.find((request) => request.url === '/w/v1/auth/refresh')!
    expect(refreshCall.body).toEqual({ refreshToken: 'rt-login-alpha' })
    expect(refreshCall.url).not.toContain('rt-login-alpha')
    expect(header(refreshCall.headers, 'x-refresh-token')).toBe('')

    // refresh 后 sessionKey 保留；再次业务请求仍可双因子签名（aesKey 为设备级，无需重新握手）。
    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'runtime-user',
    })
    expect(store.getSession()?.sessionKey).toBe(SESSION_KEY)

    await client.signout()
    expect(store.getSession()).toBeNull()
    // 设备 RSA 私钥跨登出保留（设备级）。
    expect(store.getDeviceRsaKey()).toContain('BEGIN PRIVATE KEY')
    const signoutCall = requests.find((request) => request.url === '/w/v1/auth/signout')!
    expect(signoutCall.body).toEqual({
      refreshToken: 'rt-rotated-from-rt-login-alpha',
    })
    expect(signoutCall.url).not.toContain('rt-rotated-from-rt-login-alpha')
    expect(header(signoutCall.headers, 'x-refresh-token')).toBe('')
  })

  it('账号 B：OTP 登录固定 mobile-app 端，MFA 与管理员口令端点可用（双因子签名），body RT 刷新可用', async () => {
    resetServerState()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })

    await otp.send({ type: 'sms', identifier: '13800138000' })
    await otp.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()

    const verifyCall = requests.find((request) => request.url === '/w/v1/auth/otp/verify')!
    expect(header(verifyCall.headers, 'x-client-type')).toBe('mobile-app')
    expect(verifyCall.url).toContain('/w/v1/auth/otp/verify')

    const verifyBody = verifyCall.body as {
      clientType?: string
      identifier?: string
    }
    expect(verifyBody.clientType).toBe('mobile-app')
    expect(verifyBody.identifier).toBe('13800138000')
    expect(store.getSession()?.userName).toBe('beta-user')

    await expect(client.get({ url: '/auth/mfa/status' })).resolves.toEqual([
      { type: 'totp', enabled: true },
    ])
    expect(requests.filter((request) => request.url === '/w/v1/auth/mfa/status')).toHaveLength(1)
    expect(challengeCalls).toBe(1)
    expect(aesKeyCalls).toBe(1)
    const requestCountAfterMfa = requests.length

    // 已认证会话不再按账号类别本地拦截；管理员口令端点进入服务端签名/权限校验链。
    await expect(
      client.post({ url: '/auth/opaque/admin/password/update/start', data: {} }),
    ).resolves.toEqual({ start: 'opaque-start' })
    expect(requests).toHaveLength(requestCountAfterMfa + 1)

    await client.refresh()
    expect(store.getSession()?.refreshToken).toBe('rt-rotated-from-rt-login-beta')
  })

  it('真实 HTTP MFA verify：带 x-refresh-token 轮换 RT；40102 清态并退回登录步骤', async () => {
    resetServerState()
    const flush = vi.fn(async () => undefined)
    const store = createSessionStore({ ...createMemoryStorage(), flush })
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    const mfa = createMfaApi({ client, store, identity })

    await otp.login({ type: 'email', identifier: 'admin@example.com', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()
    expect(store.getSession()?.refreshToken).toBe('rt-login-alpha')
    const flushCallsAfterLogin = flush.mock.calls.length

    const updated = await mfa.verifyTotp('123456', true)
    expect(updated.refreshToken).toBe('rt-mfa-rotated')
    expect(store.getSession()?.refreshToken).toBe('rt-mfa-rotated')
    expect(store.getSession()?.sessionKey).toBe(SESSION_KEY)
    expect(flush.mock.calls.length).toBeGreaterThan(flushCallsAfterLogin)

    const verifyCall = requests.find(
      (request) => request.url === '/w/v1/system/user/mfa/totp/verify',
    )!
    expect(header(verifyCall.headers, 'x-refresh-token')).toBe('rt-login-alpha')
    expect(header(verifyCall.headers, 'cookie')).toBe('')
    expect(header(verifyCall.headers, 'x-sign-mode')).toBe('')
    expect(header(verifyCall.headers, 'x-sign-key-id')).toBe('')
    expect(header(verifyCall.headers, 'x-sign')).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(header(verifyCall.headers, 'x-sign-version')).toBe('3')
    expect(verifyCall.body).toEqual({ code: '123456', trusted: true })

    // 验证失败（40115）：保留会话，留在 MFA 步骤重试（此时握手材料 / aesKey 已验证可复用）。
    const failedCode = await mfa.verifyTotp('111111').catch((error: unknown) => error)
    expect(failedCode).toMatchObject({ code: 40115 })
    expect(store.getSession()?.refreshToken).toBe('rt-mfa-rotated')
    expect(
      resolveMfaVerifyTransition({ ok: false, error: failedCode, sessionPresent: true }).step,
    ).toBe('mfa')

    // 入口闸 40102：fetch-client 清掉 AT/RT，登录页状态机退回登录步骤（不停在不可达 MFA 页）。
    const expired = await mfa.verifyTotp('000000').catch((error: unknown) => error)
    expect(expired).toMatchObject({ code: 40102 })
    expect(store.getSession()).toBeNull()
    expect(flush.mock.calls.length).toBeGreaterThan(flushCallsAfterLogin + 1)
    const transition = resolveMfaVerifyTransition({
      ok: false,
      error: expired,
      sessionPresent: store.getSession() !== null,
    })
    expect(transition.step).toBe('login')
    expect(transition.error).toContain('重新登录')
  })

  it('aT 过期（/sign/* optional JWT 吞成匿名 → 40605）：握手前主动 refresh 一次后重试成功', async () => {
    resetServerState()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    await otp.login({ type: 'email', identifier: 'admin@example.com', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()

    // 模拟服务端判定旧 AT 已过期：currentAt 指向另一个新 AT（旧 AT 的 40101 由业务入口返回，
    // 而 /sign/* 是 optional JWT，会把旧 AT 当匿名 → 40605，需要握手侧先 refresh）。
    currentAt = makeAccessToken({
      ct: 'mobile-app',
      userName: 'alpha-user',
      expSeconds: RUNTIME_EXP_SECONDS - 10,
      sid: TEST_SID,
    })

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'runtime-user',
    })
    const refreshCalls = requests.filter((request) => request.url === '/w/v1/auth/refresh')
    expect(refreshCalls).toHaveLength(1)
    expect(store.getSession()?.refreshToken).toBe('rt-rotated-from-rt-login-alpha')
    // 握手重试发生在 refresh 之后：challenge 先 40605 一次，再用新 AT 成功。
    expect(challengeCalls).toBe(2)
    expect(initialCalls).toBe(1)
    expect(aesKeyCalls).toBe(1)
  })

  it('aT 过期握手 40605 → 直接刷新 40102 updatePass：清会话并记录凭据变更登录页 notice', async () => {
    resetServerState()
    resetMobileSessionEndNoticeForTests()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    await otp.login({ type: 'email', identifier: 'admin@example.com', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()

    // 旧 AT 失效（/sign/* 吞成匿名 → 40605）；此次不是业务入口 40101，刷新发生在握手侧
    // `bridge.refresh({clearOnFailure:false})`，不经 request 的 endSession 协调器。
    currentAt = makeAccessToken({
      ct: 'mobile-app',
      userName: 'alpha-user',
      expSeconds: RUNTIME_EXP_SECONDS - 10,
      sid: TEST_SID,
    })
    refreshFailure = {
      code: 40102,
      msg: 'refresh token expired',
      meta: { revokeReason: 'updatePass' },
    }

    const error = await client.get({ url: '/system/user/me' }).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 40102, meta: { revokeReason: 'updatePass' } })
    expect(store.getSession()).toBeNull()
    expect(requests.filter((request) => request.url === '/w/v1/auth/refresh')).toHaveLength(1)
    // 回归：直接刷新终态清态时也要留下登录页一次性原因（此前丢失凭据变更提示）。
    expect(consumeMobileSessionEndNotice()).toMatchObject({
      kind: 'credential-changed',
      reason: 'credentialChanged',
      fallbackTitle: '账号安全信息已变更',
      fallback: '账号安全信息已变更，请重新登录。',
    })
  })

  it('40112（验签失败）：失效签名材料 + 重新握手（force）后重放一次成功', async () => {
    resetServerState()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    await otp.login({ type: 'email', identifier: 'admin@example.com', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()

    failNextSignature = true
    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'runtime-user',
    })
    expect(requests.filter((request) => request.url === '/w/v1/system/user/me')).toHaveLength(2)
    expect(challengeCalls).toBe(2)
    expect(aesKeyCalls).toBe(2)
    expect(store.getSession()).not.toBeNull()
  })

  it('40012（服务端无设备公钥）：recoverCrypto 重新 challenge/initial/aes-key 后重放一次成功', async () => {
    resetServerState()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    await otp.login({ type: 'email', identifier: 'admin@example.com', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()

    // 首次业务请求：握手先完成（challenge/initial/aes-key），随后服务端「刚好」丢了公钥 → 40012。
    missingPubKeyOnce = true
    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'runtime-user',
    })
    expect(requests.filter((request) => request.url === '/w/v1/system/user/me')).toHaveLength(2)
    expect(challengeCalls).toBe(2)
    expect(initialCalls).toBe(2)
    expect(aesKeyCalls).toBe(2)
    expect(store.getSession()).not.toBeNull()
  })

  it('40113（缺 aesKey）：失效材料 + 重取 /aes-key（重新握手）后重放一次成功', async () => {
    resetServerState()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    await otp.login({ type: 'email', identifier: 'admin@example.com', verifyCode: '123456' })
    await client.ensureSessionKeyAfterLogin()

    missingAesKeyOnce = true
    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({
      id: 'u1',
      userName: 'runtime-user',
    })
    expect(requests.filter((request) => request.url === '/w/v1/system/user/me')).toHaveLength(2)
    expect(challengeCalls).toBe(2)
    expect(aesKeyCalls).toBe(2)
    expect(store.getSession()).not.toBeNull()
  })

  it('旧 v1 签名头不再出现：全程无 X-Sign-Key-Id / X-Sign-Mode', () => {
    expect(requests.length).toBeGreaterThan(0)
    for (const request of requests) {
      expect(header(request.headers, 'x-sign-key-id')).toBe('')
      expect(header(request.headers, 'x-sign-mode')).toBe('')
    }
  })
})
