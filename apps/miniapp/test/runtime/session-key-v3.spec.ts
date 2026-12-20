import type { MiniProgramTestProject } from 'weapp-vite/test'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, verify as cryptoVerify, randomBytes } from 'node:crypto'
import path from 'node:path'
import {
  WalnutAdminConstAppResponseCode as Code,
  WalnutAdminConstAppTokenKey,
} from '@walnut/contract'
import {
  buildSessionKeyPopRaw,
  buildSignV3Raw,
  parseSignV3Envelope,
} from '@walnut/sign-sdk/protocol'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'
import {
  createSignHandshakeHostMocks,
  installRuntimeWxRandomValues,
} from './sign-handshake-host-mocks'

/**
 * Sign v3（会话 P-256）真实编译产物 headless 验证（weapp-vite/test；非 DevTools / 真机）：
 * - 登录完成 → status（auto 选版）→ challenge → register：Node OpenSSL 真实验 PoP（独立 verifier）；
 * - 随后 `GET /auth/permissions` 走 v3，按实际 `wx.request` 的 URL/method/头重建 canonical 并验签；
 * - sign-free 的 challenge/register 不带 `X-Sign`；私钥封存在 wxEncryptedStorage 独立槽（密文无 JWK 明文）；
 * - observe（recommended=2）不登记、已登录请求保持 v2；40127 终态清本地 key / 会话并回登录页。
 */

const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

const SID = 'c'.repeat(32)
const USER_ID = 'user-v3'
const DEVICE_ID = `d1_${'d'.repeat(32)}`
const SESSION_KEY = Buffer.alloc(32, 9).toString('base64')
const REFRESH_TOKEN = 'rt-v3-runtime'
/** 与 `apps/miniapp/src/utils/storage-crypto.ts` 的 `SESSION_KEY_STORAGE_KEY` 一致（runtime 配置无 `@` alias）。 */
const SESSION_KEY_STORE = 'WALNUT_MINI_SESSION_KEY_STORE'
const ACCESS_KEY = WalnutAdminConstAppTokenKey.ACCESS

type Mode = 'prefer' | 'required' | 'observe'

interface RequestLog {
  url: string
  method: string
  data?: unknown
  header?: Record<string, string>
}

interface SessionLike {
  getWx?: () => unknown
  getCurrentPages?: () => Array<{ route?: string }>
  callWxMethod: (name: string, ...args: unknown[]) => unknown
  getRequestLogs?: () => RequestLog[]
}

let project: MiniProgramTestProject | undefined
let mode: Mode = 'prefer'
let permissionsPolicy: 'ok' | 'session-key-revoked' = 'ok'
let challengeCalls = 0
let registerCalls = 0
let statusCalls = 0
let permissionsCalls = 0
let popVerified = false
let registered: { kid: string; spki: string } | null = null
let challenge: { id: string; challenge: string; issuedAt: number; expiresAt: number } | null = null

function success(data: unknown): string {
  return JSON.stringify({ code: Code.SUCCESS, msg: 'ok', data })
}

function failure(code: number, msg: string, meta?: Record<string, unknown>): string {
  return JSON.stringify({ code, msg, data: null, ...(meta === undefined ? {} : { meta }) })
}

function bodyOf(options: { data?: unknown }): Record<string, unknown> {
  const raw = options.data
  if (raw === undefined || raw === null || raw === '') return {}
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  if (typeof raw === 'object') return raw as Record<string, unknown>
  return {}
}

function accessTokenFor(sid: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      userId: USER_ID,
      userName: 'v3tester',
      realm: 'admin',
      ct: 'miniapp',
      sid,
      mfaSetup: false,
      mfaVerified: false,
    }),
    'utf8',
  ).toString('base64url')
  return `header.${payload}.signature`
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

/** 独立 verifier：Node OpenSSL（不经过 noble / SDK verify）。 */
function verifyEs256Sync(
  spkiBase64Url: string,
  message: string,
  signatureBase64Url: string,
): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(spkiBase64Url, 'base64url'),
      format: 'der',
      type: 'spki',
    })
    const signature = Buffer.from(signatureBase64Url, 'base64url')
    if (signature.length !== 64) return false
    return cryptoVerify(
      'sha256',
      Buffer.from(message, 'utf8'),
      { key, dsaEncoding: 'ieee-p1363' },
      signature,
    )
  } catch {
    return false
  }
}

function kidForSpki(spkiBase64Url: string): string {
  const der = Buffer.from(spkiBase64Url, 'base64url')
  return `sk1-${createHash('sha256').update(der).digest().subarray(0, 12).toString('base64url')}`
}

function fpForSpki(spkiBase64Url: string): string {
  return sha256Hex(Buffer.from(spkiBase64Url, 'base64url'))
}

function resetServerState(): void {
  mode = 'prefer'
  permissionsPolicy = 'ok'
  challengeCalls = 0
  registerCalls = 0
  statusCalls = 0
  permissionsCalls = 0
  popVerified = false
  registered = null
  challenge = null
}

const MESSAGES = { 'menu.title': '首页' }

const CAPABILITIES_RESPONSE = {
  password: { enabled: false },
  otp: {
    sms: { enabled: true, sendEnabled: true, configured: true },
    email: { enabled: true, sendEnabled: true, configured: true },
  },
  wechat: { enabled: false, legacy: true },
}

const AUTH_CAPABILITIES_RESPONSE = {
  carrier: {
    clientType: 'miniapp',
    refreshToken: 'body',
    capSolver: 'cap-wx',
    sign: 'session',
    mfaFactorUi: false,
    qrConfirmUi: true,
    opaqueClient: true,
  },
  channels: {
    otp: {
      sms: { enabled: true, sendEnabled: true, configured: true },
      email: { enabled: true, sendEnabled: true, configured: true },
    },
    opaque: { enabled: true },
    qr: { enabled: true },
    oauth: { enabled: false, providers: {} },
    wechat: { enabled: false, legacy: true },
  },
  registration: { allowed: false, targetRealm: null, allowedRealms: [] },
}

function capabilityFor(current: Mode) {
  if (current === 'observe') {
    return { mode: 'observe', accepted: [2, 3], recommended: 2, required: false }
  }
  if (current === 'required') {
    return { mode: 'required', accepted: [3], recommended: 3, required: true }
  }
  return { mode: 'prefer', accepted: [2, 3], recommended: 3, required: false }
}

function requestMocks() {
  return [
    {
      url: /\/system\/locale\/message\/zh_CN$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(MESSAGES),
    },
    {
      url: /\/system\/device\/initial$/,
      method: 'POST',
      statusCode: 200,
      response: () => success({ deviceId: DEVICE_ID }),
    },
    {
      url: /\/auth\/app\/capabilities$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(CAPABILITIES_RESPONSE),
    },
    {
      url: /\/auth\/capabilities$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(AUTH_CAPABILITIES_RESPONSE),
    },
    {
      url: /\/auth\/otp\/verify$/,
      method: 'POST',
      statusCode: 200,
      response: () =>
        success({
          accessToken: accessTokenFor(SID),
          refreshToken: REFRESH_TOKEN,
          sessionKey: SESSION_KEY,
          clientType: 'miniapp',
        }),
    },
    {
      url: /\/auth\/permissions$/,
      method: 'GET',
      statusCode: 200,
      response: () => {
        permissionsCalls += 1
        if (permissionsPolicy === 'session-key-revoked') {
          return failure(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'session key revoked', {
            reason: 'key_state_revoked',
          })
        }
        return success({
          permissionMenuTree: [],
          permissionStrings: [],
          indexMenuName: null,
        })
      },
    },
    {
      url: /\/auth\/session-key\/status$/,
      method: 'GET',
      statusCode: 200,
      response: () => {
        statusCalls += 1
        const capability = capabilityFor(mode)
        const state = registered === null ? 'none' : 'active'
        return success({
          key: {
            state,
            activeKid: registered?.kid ?? null,
            alg: registered === null ? null : 'ES256',
            registeredAt: registered === null ? null : Date.now(),
            previousKid: null,
            previousRetireAt: null,
          },
          registration: {
            allowed: registered === null,
            reason: registered === null ? 'fresh_login_ok' : 'already_registered',
          },
          signVersions: capability,
        })
      },
    },
    {
      url: /\/auth\/session-key\/challenge$/,
      method: 'POST',
      statusCode: 200,
      response: (options: { data?: unknown }) => {
        challengeCalls += 1
        const body = bodyOf(options)
        if (body.purpose !== 'register') {
          return failure(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'bad purpose', {
            reason: 'challenge_invalid',
          })
        }
        const now = Date.now()
        challenge = {
          id: `sc_${randomBytes(16).toString('hex')}`,
          challenge: randomBytes(32).toString('base64url'),
          issuedAt: now,
          expiresAt: now + 120_000,
        }
        return success({
          challengeId: challenge.id,
          challenge: challenge.challenge,
          purpose: 'register',
          sid: SID,
          userId: USER_ID,
          deviceId: DEVICE_ID,
          issuedAt: challenge.issuedAt,
          expiresAt: challenge.expiresAt,
        })
      },
    },
    {
      url: /\/auth\/session-key\/register$/,
      method: 'POST',
      statusCode: 200,
      response: (options: { data?: unknown }) => {
        registerCalls += 1
        const body = bodyOf(options)
        const pending = challenge
        if (pending === null || body.challengeId !== pending.id) {
          return failure(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'bad challenge', {
            reason: 'challenge_invalid',
          })
        }
        const spki = String(body.publicKey ?? '')
        const kid = String(body.kid ?? '')
        const signature = String(body.signature ?? '')
        if (body.alg !== 'ES256' || kid !== kidForSpki(spki)) {
          return failure(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'bad key material', {
            reason: 'kid_mismatch',
          })
        }
        const raw = buildSessionKeyPopRaw({
          purpose: 'register',
          sid: SID,
          userId: USER_ID,
          deviceId: DEVICE_ID,
          kid,
          alg: 'ES256',
          spkiSha256Hex: fpForSpki(spki),
          previousKid: '',
          challengeId: body.challengeId as string,
          challenge: pending.challenge,
          issuedAt: pending.issuedAt,
          expiresAt: pending.expiresAt,
        })
        popVerified = verifyEs256Sync(spki, raw, signature)
        if (!popVerified) {
          return failure(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'bad pop', {
            reason: 'pop_invalid',
          })
        }
        registered = { kid, spki }
        return success({
          sid: SID,
          kid,
          alg: 'ES256',
          state: 'active',
          registeredAt: Date.now(),
        })
      },
    },
    // Round6 起登录后握手 = challenge → initial → aes-key。
    ...createSignHandshakeHostMocks(),
  ]
}

async function waitFor(predicate: () => boolean, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function headerOf(log: RequestLog, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(log.header ?? {})) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function logsOf(session: SessionLike): RequestLog[] {
  return session.getRequestLogs?.() ?? []
}

function isSessionKeyLog(log: RequestLog, suffix: string): boolean {
  return log.url.includes(`/auth/session-key/${suffix}`)
}

/** 从 wx.request 实际 URL 拆出业务 path/query（baseURL = `https://<your-domain>/w/v1`）。 */
function businessTarget(rawUrl: string): { path: string; query?: string } {
  const marker = '/w/v1'
  const index = rawUrl.indexOf(marker)
  const rest = index >= 0 ? rawUrl.slice(index + marker.length) : rawUrl
  const queryIndex = rest.indexOf('?')
  if (queryIndex < 0) return { path: rest || '/' }
  return {
    path: rest.slice(0, queryIndex) || '/',
    query: rest.slice(queryIndex + 1),
  }
}

/** 用实际请求日志重建 v3 canonical，并用 Node OpenSSL 真实验签。 */
function verifyLoggedV3Request(log: RequestLog, spki: string): { ok: boolean; raw: string } {
  const fullHeaders: Record<string, string> = {}
  for (const [key, value] of Object.entries(log.header ?? {})) fullHeaders[key] = value
  const signHeader = headerOf(log, 'x-sign') ?? ''
  const envelope = parseSignV3Envelope(signHeader)
  if (envelope === null) return { ok: false, raw: '' }
  if (headerOf(log, 'x-sign-version') !== '3') return { ok: false, raw: '' }
  const target = businessTarget(log.url)
  const rawBody =
    typeof log.data === 'string' ? log.data : log.data === undefined ? '' : JSON.stringify(log.data)
  const contentType = headerOf(log, 'content-type') ?? ''
  const ticket = headerOf(log, 'x-sign-ticket') ?? ''
  const raw = buildSignV3Raw({
    method: log.method.toUpperCase(),
    path: target.path,
    ...(target.query === undefined ? {} : { query: target.query }),
    ...(rawBody === '' ? {} : { contentType }),
    bodySha256Hex: sha256Hex(rawBody),
    timestamp: headerOf(log, 'x-timestamp') ?? '',
    nonce: headerOf(log, 'x-nonce') ?? '',
    kid: envelope.kid,
    sid: SID,
    ...(ticket === '' ? {} : { ticketId: ticket }),
    ua: MINIAPP_SIGN_UA,
  })
  return { ok: verifyEs256Sync(spki, raw, envelope.signature), raw }
}

async function submitOtpLogin(
  project: MiniProgramTestProject,
  sid: string = SID,
): Promise<{ session: SessionLike; close: () => Promise<void> }> {
  // 每个用例独立项目会话；登录页默认 OTP 手机验证码。
  const page = await project.renderPage('/pages/login/index')
  const session = (page.page as unknown as { session: SessionLike }).session
  // 模拟器未内建 wx.getRandomValues：注入 Node CSPRNG（RSA / P-256 / vault / nonce 共用 wx 池）。
  installRuntimeWxRandomValues(session)
  void sid
  await page.screen.findByText('手机验证码')
  const inputs = page.screen.getAllByAttribute('class', /wd-input__inner/)
  expect(inputs.length).toBeGreaterThanOrEqual(2)
  await page.page.callMethod('handleIdentifierInput', { value: '13800138000' })
  await page.page.callMethod('handleCodeInput', { value: '123456' })
  await page.user.tap(page.screen.getByAttribute('class', /login__agreement-row/))
  await page.screen.refresh()
  await page.user.tap(page.screen.getByRole('button', { name: /^登\s*录$/ }))
  return { session, close: page.close }
}

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })
  project = createTestProject({
    artifact,
    host: { request: requestMocks() },
  })
})

beforeEach(() => {
  resetServerState()
})

afterAll(async () => {
  await project?.close()
})

describe('登录后 Sign v3 真实编译产物（weapp-vite/test）', () => {
  it('登录完成 → status(auto)→challenge→register（OpenSSL 验 PoP）→ 已登录请求 v3（OpenSSL 验签）+ 密文封存', async () => {
    const { session, close } = await submitOtpLogin(project!)
    try {
      // 1) 等 ensure 完成（register 成功）并等到 /auth/permissions 发出。
      await waitFor(() => registered !== null && permissionsCalls > 0)
      const logs = logsOf(session)

      const challengeLogs = logs.filter((log) => isSessionKeyLog(log, 'challenge'))
      const registerLogs = logs.filter((log) => isSessionKeyLog(log, 'register'))
      expect(challengeCalls).toBe(1)
      expect(registerCalls).toBe(1)
      expect(challengeLogs.length).toBe(1)
      expect(registerLogs.length).toBe(1)
      expect(popVerified).toBe(true)
      expect(registered?.kid).toMatch(/^sk1-[\w-]{16}$/)

      // sign-free：challenge / register 不带签名头（保留登录前 / 登记阶段不签）。
      for (const log of [...challengeLogs, ...registerLogs]) {
        expect(headerOf(log, 'x-sign')).toBeUndefined()
        expect(headerOf(log, 'x-sign-version')).toBeUndefined()
      }

      // 2) 已登录 /auth/permissions 必须是 v3 头（真实验签）。
      const permissionLogs = logs.filter(
        (log) => log.url.includes('/auth/permissions') && headerOf(log, 'x-sign') !== undefined,
      )
      expect(permissionLogs.length).toBeGreaterThan(0)
      const v3Logs = permissionLogs.filter((log) => headerOf(log, 'x-sign-version') === '3')
      expect(
        v3Logs.length,
        JSON.stringify(
          permissionLogs.map((log) => ({ url: log.url, header: log.header })),
          null,
          2,
        ),
      ).toBeGreaterThan(0)

      const permissionsLog = v3Logs[v3Logs.length - 1]!
      expect(headerOf(permissionsLog, 'x-sign')).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
      expect(headerOf(permissionsLog, 'x-nonce')).toMatch(/^[0-9a-f]{32}$/)
      expect(Number(headerOf(permissionsLog, 'x-timestamp'))).toBeGreaterThan(0)
      const checked = verifyLoggedV3Request(permissionsLog, registered!.spki)
      expect(checked.ok, `v3 signature must verify; raw=${JSON.stringify(checked.raw)}`).toBe(true)
      expect(checked.raw).toContain(`\n32:${SID}\n`)
      expect(checked.raw).toContain(`\n20:${registered!.kid}\n`)

      // 3) 私钥封存：独立 wx storage 槽是加密记录（不外露 JWK / 私钥 / kid 明文）。
      const sealed = String(session.callWxMethod('getStorageSync', SESSION_KEY_STORE) ?? '')
      expect(sealed).not.toBe('')
      expect(sealed).not.toContain('"jwk"')
      expect(sealed).not.toContain('"d"')
      expect(sealed).not.toContain(registered!.kid)
      expect(sealed).not.toContain('sk1-')

      // 4) 登录后路由应已离开登录页（进入首页）。
      await waitFor(() => {
        const current = session.getCurrentPages?.().at(-1)?.route ?? ''
        return current.includes('home')
      })
    } finally {
      await close()
    }
  }, 120_000)

  it('observe（recommended=2）→ 保持 v2：不登记；已登录请求仍带 X-Sign-Version: 2', async () => {
    mode = 'observe'
    const { session, close } = await submitOtpLogin(project!)
    try {
      await waitFor(
        () =>
          permissionsCalls > 0 &&
          logsOf(session).some(
            (log) =>
              log.url.includes('/auth/permissions') && headerOf(log, 'x-sign-version') === '2',
          ),
      )
      const logs = logsOf(session)
      expect(statusCalls).toBeGreaterThanOrEqual(1)
      expect(challengeCalls).toBe(0)
      expect(registerCalls).toBe(0)
      expect(registered).toBeNull()
      expect(logs.filter((log) => isSessionKeyLog(log, 'challenge')).length).toBe(0)
      expect(logs.filter((log) => isSessionKeyLog(log, 'register')).length).toBe(0)

      const v2Logs = logs.filter(
        (log) => log.url.includes('/auth/permissions') && headerOf(log, 'x-sign-version') === '2',
      )
      expect(v2Logs.length).toBeGreaterThan(0)
      expect(headerOf(v2Logs[v2Logs.length - 1]!, 'x-sign')).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)

      // 未登记 → 不写会话密钥封存槽。
      const sealed = String(session.callWxMethod('getStorageSync', SESSION_KEY_STORE) ?? '')
      expect(sealed).toBe('')
    } finally {
      await close()
    }
  }, 120_000)

  it('40127 终态（session-key-revoked）→ 清本地 key + 清会话 + 回登录页', async () => {
    permissionsPolicy = 'session-key-revoked'
    const { session, close } = await submitOtpLogin(project!)
    try {
      // 注册成功且 v3 请求发出（随后服务端 40127）。
      await waitFor(() => registered !== null && permissionsCalls > 0)
      // 终态清理：ACCESS / 会话密钥槽都被清掉，并 reLaunch 回登录页。
      await waitFor(() => {
        const access = session.callWxMethod('getStorageSync', ACCESS_KEY)
        const keyStore = session.callWxMethod('getStorageSync', SESSION_KEY_STORE)
        return !access && !keyStore
      }, 30_000)
      await waitFor(() => {
        const current = session.getCurrentPages?.().at(-1)?.route ?? ''
        return current.includes('login')
      }, 30_000)

      expect(session.callWxMethod('getStorageSync', ACCESS_KEY)).toBeFalsy()
      expect(session.callWxMethod('getStorageSync', SESSION_KEY_STORE)).toBeFalsy()
    } finally {
      await close()
    }
  }, 120_000)
})
