import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { CryptoRecoveryInput, SignerInput } from '@walnut/request/types'
import type { MobileSigningMaterial } from './mobile-crypto-session'
import type { MobileCryptoRuntime } from './runtime'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { AuthRoutes, SecurityRoutes } from '@walnut/contract'
import { buildSignV2Raw, MINIAPP_SIGN_UA, signV2EpochForTimestamp } from '@walnut/sign-sdk'
import { describe, expect, it, vi } from 'vitest'
import { accessTokenFor, TEST_NOW } from '@/http/__tests__/test-utils'
import { createSessionStore, SESSION_STORAGE_KEYS } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { createMobileCryptoSession } from './mobile-crypto-session'
import { SignKeyResetRequiredError } from './sign-recovery'

/**
 * `crypto/mobile-crypto-session.ts` 协议状态机单测（fake server + fake crypto runtime）：
 * challenge → decrypt nonce → PoP initial → `/aes-key` v1 信封 → 双因子浏览器式签名；
 * 单飞 / 缓存 / 失效 / 换会话 / 登出保留设备 key；AT 过期主动 refresh；40605/40099/40012 有界自愈；
 * 缺 sessionKey 不降级；旧 signKey 端点 / 存储绝不触碰。
 * 真实 WebCrypto + 真实 `crypto-sdk` 的端到端见 `src/http/runtime.test.ts`。
 */

const DEVICE_ID = `d1_${'a'.repeat(32)}`
const SESSION_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')
const OTHER_SESSION_KEY = Buffer.from('fedcba9876543210fedcba9876543210').toString('base64')
const NONCE = 'c'.repeat(32)
const AES_KEY = 'fake-aes-key-0123456789abcdefghijklmnop'
const HKDF_INFO = 'walnut-admin-api-sign-v1'

function validAccessToken(userName = 'tester'): string {
  return accessTokenFor({
    clientType: 'mobile-app',
    realm: 'admin',
    userName,
    expSeconds: Math.floor(TEST_NOW / 1000) + 3600,
  })
}

function expiredAccessToken(): string {
  return accessTokenFor({
    clientType: 'mobile-app',
    realm: 'admin',
    userName: 'tester',
    expSeconds: Math.floor(TEST_NOW / 1000) - 10,
  })
}

/** fake crypto runtime：真签名（纯 JS HKDF/HMAC） + 假的 RSA 原语句柄（真实 RSA 在 runtime.test）。 */
function createFakeRuntime(
  options: { previousChallenge?: string | null; canDecryptPrevious?: boolean } = {},
) {
  let generation = 0
  let lastPublicKey = ''
  const runtime: MobileCryptoRuntime = {
    mode: 'webcrypto',
    probe: {
      mode: 'webcrypto',
      isSecureContext: true,
      hasCrypto: true,
      hasSubtle: true,
      hasGetRandomValues: true,
      hasTextEncoder: true,
      subtleMethods: [
        'digest',
        'importKey',
        'deriveBits',
        'sign',
        'encrypt',
        'decrypt',
        'generateKey',
        'exportKey',
      ],
      missing: [],
    },
    provider: {} as MobileCryptoRuntime['provider'],
    async generateDeviceKeyPair() {
      generation += 1
      lastPublicKey = `-----BEGIN PUBLIC KEY-----\n${'A'.repeat(340)}${generation}\n-----END PUBLIC KEY-----`
      return {
        publicKeyPem: lastPublicKey,
        privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${'B'.repeat(820)}${generation}\n-----END PRIVATE KEY-----`,
      }
    },
    async importDevicePrivateKey(pem) {
      return {
        kind: 'webcrypto',
        type: 'private',
        key: pem,
        extractable: false,
      } as never
    },
    async selfTestDeviceKey() {
      // fake 原语：不做真实 OAEP 自检；真实链路由 device-rsa.test + runtime.test 覆盖。
    },
    async decryptOaep() {
      throw new Error('fake runtime: decryptOaep unused')
    },
    async decryptChallenge(encodedChallenge) {
      if (
        options.previousChallenge !== undefined &&
        options.previousChallenge !== null &&
        encodedChallenge === options.previousChallenge
      ) {
        if (options.canDecryptPrevious !== true) {
          throw new Error(
            'fake runtime: previous challenge cannot be decrypted without the old key',
          )
        }
        return 'previous-nonce'
      }
      return Buffer.from(encodedChallenge, 'base64').toString('utf8')
    },
    async signRaw(raw, sessionKey, material) {
      const { computeBrowserSignature } = await import('./sign-engine')
      return computeBrowserSignature('pure-js', raw, sessionKey, material)
    },
    async openV1ResponseField(encoded) {
      // fake server 用 `v1:<plaintext>` 代表已封装的 v1 响应信封（真实 RSA+AES 在 runtime.test 覆盖）。
      if (!encoded.startsWith('v1:')) throw new Error('fake runtime: invalid envelope')
      return encoded.slice(3)
    },
    describe: () => ({
      mode: 'webcrypto',
      rsaProvider: 'webcrypto',
      isSecureContext: true,
      missing: [],
    }),
  }
  return { runtime, getLastPublicKey: () => lastPublicKey }
}

interface FakeServer {
  events: string[]
  requests: string[]
  attempts: { challenge: number; initial: number; aesKey: number }
  lastChallengeBody: unknown
  lastInitialBody: unknown
  challengeIdSeq: number
  nonce: string
  aesKey: string
  hkdfInfo: string
  failures: Map<string, Array<{ code: number; meta?: Record<string, unknown> }>>
  failNext: (url: string, code: number, meta?: Record<string, unknown>) => void
  initialResult: unknown
  /** R2-B：challenge 响应里的旧公钥密文；null = 不带 */
  previousChallenge: string | null
  /** true：只有第一次 challenge 带 previousChallenge（reset 后不再带） */
  previousChallengeOnFirstChallengeOnly: boolean
  /** true：fake 设备仍持有旧私钥，能解 previousChallenge */
  canDecryptPrevious: boolean
  /** true：reset 成功后 challenge 不再带 previousChallenge（真实 server 的行为） */
  clearPreviousChallengeOnReset: boolean
  resetCount: number
  resetBodies: unknown[]
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
}

function createFakeServer(): FakeServer {
  const server: FakeServer = {
    events: [],
    requests: [],
    attempts: { challenge: 0, initial: 0, aesKey: 0 },
    lastChallengeBody: undefined,
    lastInitialBody: undefined,
    challengeIdSeq: 0,
    nonce: 'nonce-0123456789abcdefghijklmnopqrstuvwxyz',
    aesKey: AES_KEY,
    hkdfInfo: HKDF_INFO,
    failures: new Map(),
    failNext(url, code, meta) {
      const queue = server.failures.get(url) ?? []
      queue.push({ code, ...(meta === undefined ? {} : { meta }) })
      server.failures.set(url, queue)
    },
    initialResult: true,
    previousChallenge: null,
    previousChallengeOnFirstChallengeOnly: false,
    canDecryptPrevious: false,
    clearPreviousChallengeOnReset: false,
    resetCount: 0,
    resetBodies: [],
    async request<T = unknown>(config: BusinessFetchRequestConfig): Promise<T> {
      const url = config.url
      server.events.push(url)
      server.requests.push(url)
      const queue = server.failures.get(url)
      const failure = queue?.shift()
      const settle = (value: unknown): T => value as T

      if (url === SecurityRoutes.SIGN_CHALLENGE) server.attempts.challenge += 1
      if (url === SecurityRoutes.SIGN_INITIAL) server.attempts.initial += 1
      if (url === SecurityRoutes.SIGN_AES_KEY) server.attempts.aesKey += 1
      if (url === SecurityRoutes.SIGN_RESET) {
        server.resetCount += 1
        server.resetBodies.push(config.data)
      }

      if (failure !== undefined) {
        throw Object.assign(new Error(`fake server error ${failure.code}`), {
          name: 'FetchHttpError',
          code: failure.code,
          // 与真实 FetchHttpError 同形：调用路径 + 业务 meta（R2-B 恢复判定依赖 path）。
          path: url,
          ...(failure.meta === undefined ? {} : { meta: failure.meta }),
        })
      }

      if (url === SecurityRoutes.SIGN_CHALLENGE) {
        server.lastChallengeBody = config.data
        server.challengeIdSeq += 1
        const withPrevious =
          server.previousChallenge !== null &&
          (!server.previousChallengeOnFirstChallengeOnly || server.attempts.challenge === 1)
        return settle({
          challengeId: `ch_${server.challengeIdSeq}`,
          challenge: Buffer.from(server.nonce, 'utf8').toString('base64'),
          expiresAt: TEST_NOW + 120_000,
          ...(withPrevious ? { previousChallenge: server.previousChallenge } : {}),
        })
      }
      if (url === SecurityRoutes.SIGN_RESET) {
        if (server.clearPreviousChallengeOnReset) server.previousChallenge = null
        return settle(true)
      }
      if (url === SecurityRoutes.SIGN_INITIAL) {
        server.lastInitialBody = config.data
        return settle(server.initialResult)
      }
      if (url === SecurityRoutes.SIGN_AES_KEY) {
        return settle({ aesKey: `v1:${server.aesKey}`, hkdfInfo: server.hkdfInfo })
      }
      throw new Error(`fake server: unexpected request ${url}`)
    },
  }
  return server
}

function createHarness(
  options: {
    withSession?: boolean
    accessToken?: string
    sessionKey?: string
    server?: FakeServer
  } = {},
) {
  const storage = createMemoryStorage()
  const store = createSessionStore(storage)
  store.setDeviceId(DEVICE_ID)
  if (options.withSession !== false) {
    store.setSession({
      accessToken: options.accessToken ?? validAccessToken(),
      refreshToken: 'rt-1',
      sessionKey: options.sessionKey ?? SESSION_KEY,
      userName: 'tester',
    })
  }
  const server = options.server ?? createFakeServer()
  const fake = createFakeRuntime({
    previousChallenge: server.previousChallenge,
    canDecryptPrevious: server.canDecryptPrevious,
  })
  let refreshImpl: () => Promise<void> = async () => {
    const current = store.getSession()
    if (current !== null) {
      store.setSession({
        ...current,
        accessToken: validAccessToken('refreshed'),
        refreshToken: 'rt-2',
      })
    }
  }
  const refreshSession = vi.fn(async () => {
    server.events.push('refresh')
    await refreshImpl()
  })
  const session = createMobileCryptoSession({
    store,
    request: (config) => server.request(config),
    refreshSession,
    now: () => TEST_NOW,
    nonce: () => NONCE,
    runtimeFactory: async () => fake.runtime,
  })
  return {
    storage,
    store,
    server,
    fake,
    session,
    refreshSession,
    setRefreshImpl: (impl: () => Promise<void>) => {
      refreshImpl = impl
    },
  }
}

function expectedSignature(
  input: SignerInput,
  sessionKey: string,
  material: MobileSigningMaterial,
): string {
  // v2（Round7）：canonical 用 `input.wireBody`（若有）或按实际 JSON.stringify 归一。
  const wireBody =
    input.wireBody !== undefined
      ? input.wireBody === null || input.wireBody === ''
        ? null
        : input.wireBody
      : input.body === undefined || input.body === null || input.body === ''
        ? null
        : typeof input.body === 'string'
          ? input.body
          : JSON.stringify(input.body)
  const epoch = signV2EpochForTimestamp(TEST_NOW)
  const ticketEntry = Object.entries(input.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'x-sign-ticket',
  )
  const raw = buildSignV2Raw({
    method: input.method,
    path: input.path,
    ...(input.query === undefined ? {} : { query: input.query }),
    ...(wireBody === null ? {} : { contentType: 'application/json' }),
    bodySha256Hex: createHash('sha256')
      .update(wireBody ?? '', 'utf8')
      .digest('hex'),
    timestamp: TEST_NOW,
    nonce: NONCE,
    kid: `e${epoch}`,
    ...(ticketEntry === undefined ? {} : { ticketId: ticketEntry[1] }),
    ua: MINIAPP_SIGN_UA,
  })
  const sessionKeyHash = createHash('sha256').update(Buffer.from(sessionKey, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      sessionKeyHash,
      Buffer.from(material.aesKey, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:req:${epoch}`, 'utf8'),
      32,
    ),
  )
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

describe('rSA 握手 + 浏览器式签名（fake server / fake runtime）', () => {
  it('登录后首次带签请求：challenge → 解 nonce → initial(PoP) → /aes-key(v1 信封) → 双因子 X-Sign；缓存复用', async () => {
    const { store, server, session, fake } = createHarness()

    const material = await session.ensureSignMaterial(false)
    if (material === null) throw new Error('expected signing material after login')
    expect(material).toEqual({ aesKey: AES_KEY, hkdfInfo: HKDF_INFO })
    expect(server.attempts).toEqual({ challenge: 1, initial: 1, aesKey: 1 })
    expect(server.events).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(server.lastChallengeBody).toMatchObject({
      rsaPubKey: fake.getLastPublicKey(),
      force: true,
    })
    expect(server.lastInitialBody).toMatchObject({
      rsaPubKey: fake.getLastPublicKey(),
      force: true,
      challengeId: 'ch_1',
      nonce: server.nonce,
    })
    // 设备 RSA 私钥记录写入安全槽；无 signKey 存储、无旧端点。
    expect(store.getDeviceRsaKey()).toContain('BEGIN PRIVATE KEY')
    expect(server.requests).not.toContain('/security/sign/miniapp/key')

    // 并发 / 重复 ensure：命中缓存，不再发握手请求。
    await Promise.all([session.ensureSignMaterial(false), session.ensureSignMaterial(false)])
    expect(server.attempts).toEqual({ challenge: 1, initial: 1, aesKey: 1 })

    const input: SignerInput = {
      method: 'POST',
      url: 'https://api.example/w/v1/system/user/update?lang=zh_CN',
      path: '/system/user/update',
      query: 'lang=zh_CN',
      body: { profile: { name: '张三' } },
      headers: {},
      material,
      now: TEST_NOW,
    }
    const headers = await session.sign(input)
    const kid = `e${signV2EpochForTimestamp(TEST_NOW)}`
    expect(headers['X-Sign']).toBe(`v2.${kid}.${expectedSignature(input, SESSION_KEY, material)}`)
    expect(headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    expect(headers['X-Sign-Version']).toBe('2')
    expect(headers['X-Timestamp']).toBe(String(TEST_NOW))
    expect(headers['X-Nonce']).toBe(NONCE)
    expect(Object.keys(headers).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Version',
      'X-Timestamp',
    ])
    expect(headers['X-Sign-Mode']).toBeUndefined()
    expect(headers['X-Sign-Key-Id']).toBeUndefined()
  })

  it('ticket 头（X-Sign-Ticket）：ticketId 进 v2 canonical（与 Node 独立重算一致）；无 ticket 签名不同；不回显 ticket 头', async () => {
    const { session } = createHarness()
    const material = await session.ensureSignMaterial(false)
    if (material === null) throw new Error('expected signing material after login')

    const base: SignerInput = {
      method: 'DELETE',
      url: 'https://api.example/w/v1/system/user/identity/unbind/emailAddress/security',
      path: '/system/user/identity/unbind/emailAddress/security',
      headers: {},
      material,
      now: TEST_NOW,
    }
    const ticket = 'st_mobile_ticket'
    const withTicket: SignerInput = { ...base, headers: { 'X-Sign-Ticket': ticket } }

    const signed = await session.sign(withTicket)
    const kid = `e${signV2EpochForTimestamp(TEST_NOW)}`

    // 独立重算：buildSignV2Raw 显式带 ticketId → HKDF(sha256(sessionKey), aesKey, req:<epoch>) →
    // HMAC。与端上输出逐字节对拍（证明 X-Sign-Ticket 真的进了 canonical，不是只透传头）。
    const raw = buildSignV2Raw({
      method: base.method,
      path: base.path,
      bodySha256Hex: createHash('sha256').update('', 'utf8').digest('hex'),
      timestamp: TEST_NOW,
      nonce: NONCE,
      kid,
      ticketId: ticket,
      ua: MINIAPP_SIGN_UA,
    })
    expect(raw).toContain(`\n${Buffer.byteLength(ticket, 'utf8')}:${ticket}\n`)
    const sessionKeyHash = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
    const key = Buffer.from(
      hkdfSync(
        'sha256',
        sessionKeyHash,
        Buffer.from(material.aesKey, 'utf8'),
        Buffer.from(`walnut-reqsign-v2:req:${signV2EpochForTimestamp(TEST_NOW)}`, 'utf8'),
        32,
      ),
    )
    const independent = `v2.${kid}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
    expect(signed['X-Sign']).toBe(independent)
    expect(signed['X-Sign']).toBe(
      `v2.${kid}.${expectedSignature(withTicket, SESSION_KEY, material)}`,
    )

    // 不带 ticket 的同一请求：canonical 少一行 → 签名必须不同（防止移动端签了一个不含 ticket 的原文）。
    const unsigned = await session.sign(base)
    expect(signed['X-Sign']).not.toBe(unsigned['X-Sign'])
    // ticket 只进 canonical，不回显到签名头（一次性 ticket 由 runtime 写进原始请求头）。
    expect(Object.keys(signed).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Version',
      'X-Timestamp',
    ])
  })

  it('并发 ensure 单飞：只跑一轮 challenge/initial/aes-key', async () => {
    const { server, session } = createHarness()
    const [first, second] = await Promise.all([
      session.ensureSignMaterial(false),
      session.ensureSignMaterial(false),
    ])
    expect(first).toBe(second)
    expect(server.attempts).toEqual({ challenge: 1, initial: 1, aesKey: 1 })
  })

  it('aT 过期：先 refresh（一次）再握手；新 AT 写回会话', async () => {
    const { store, server, session, refreshSession } = createHarness({
      accessToken: expiredAccessToken(),
    })
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(server.events[0]).toBe('refresh')
    expect(server.events[1]).toBe(SecurityRoutes.SIGN_CHALLENGE)
    expect(store.getSession()?.refreshToken).toBe('rt-2')
    expect(server.attempts).toEqual({ challenge: 1, initial: 1, aesKey: 1 })
  })

  it('40605（/sign/* optional JWT 吞掉过期 AT / 绑定错配）：refresh 一次后重试成功', async () => {
    const { server, session, refreshSession } = createHarness()
    server.failNext(SecurityRoutes.SIGN_CHALLENGE, 40605)

    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(server.attempts).toEqual({ challenge: 2, initial: 1, aesKey: 1 })
  })

  it('40605 持续失败：只 refresh 一次、重试一次后原样抛出（不循环）', async () => {
    const { server, session, refreshSession } = createHarness()
    server.failNext(SecurityRoutes.SIGN_CHALLENGE, 40605)
    server.failNext(SecurityRoutes.SIGN_CHALLENGE, 40605)

    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({ code: 40605 })
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(server.attempts.challenge).toBe(2)
  })

  it('40099（challenge 过期 / nonce 不匹配）：重新 challenge 一次后成功；连续两次失败则抛出', async () => {
    const first = createHarness()
    first.server.failNext(SecurityRoutes.SIGN_CHALLENGE, 40099)
    await expect(first.session.ensureSignMaterial(false)).resolves.toMatchObject({
      aesKey: AES_KEY,
    })
    expect(first.server.attempts).toEqual({ challenge: 2, initial: 1, aesKey: 1 })

    const second = createHarness()
    second.server.failNext(SecurityRoutes.SIGN_INITIAL, 40099)
    second.server.failNext(SecurityRoutes.SIGN_INITIAL, 40099)
    await expect(second.session.ensureSignMaterial(false)).rejects.toMatchObject({ code: 40099 })
    expect(second.server.attempts.challenge).toBe(2)
    expect(second.server.attempts.initial).toBe(2)
  })

  it('40012（/aes-key 时服务端无设备公钥）：重跑 challenge/initial/aes-key 一次后成功', async () => {
    const { server, session } = createHarness()
    server.failNext(SecurityRoutes.SIGN_AES_KEY, 40012)
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.attempts).toEqual({ challenge: 2, initial: 2, aesKey: 2 })
  })

  it('invalidateSignMaterial / force：失效内存材料后重新握手（同一设备公钥，prompt 复取 aesKey）', async () => {
    const { server, session, fake } = createHarness()
    await session.ensureSignMaterial(false)
    const publicKey = fake.getLastPublicKey()
    expect(server.attempts).toEqual({ challenge: 1, initial: 1, aesKey: 1 })

    await session.invalidateSignMaterial()
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.attempts).toEqual({ challenge: 2, initial: 2, aesKey: 2 })
    expect(server.lastChallengeBody).toMatchObject({ rsaPubKey: publicKey, force: true })

    await expect(session.ensureSignMaterial(true)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.attempts).toEqual({ challenge: 3, initial: 3, aesKey: 3 })
  })

  it('sessionKey 变化 / 登出：重新握手；设备 RSA 保留；新会话使用同一设备 key；登出后 sign 返回 {}', async () => {
    const { store, server, session, fake } = createHarness()
    await session.ensureSignMaterial(false)
    const devicePublicKey = fake.getLastPublicKey()
    const deviceRecord = store.getDeviceRsaKey()
    expect(deviceRecord).not.toBeNull()

    // 新登录（换 sessionKey）→ 旧 aesKey 不复用，重新握手。
    store.setSession({
      accessToken: validAccessToken('second'),
      refreshToken: 'rt-second',
      sessionKey: OTHER_SESSION_KEY,
      userName: 'second',
    })
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.lastChallengeBody).toMatchObject({ rsaPubKey: devicePublicKey, force: true })
    expect(server.attempts.challenge).toBe(2)

    // 登出：清会话 + 内存材料；设备 RSA 私钥保留；无会话时 sign 返回空头（不发签名）。
    store.clearAuthSession()
    expect(store.getDeviceRsaKey()).toBe(deviceRecord)
    expect(await session.ensureSignMaterial(false)).toBeNull()
    await expect(
      session.sign({
        method: 'GET',
        path: '/x',
        headers: {},
        material: null,
        now: TEST_NOW,
        url: '/x',
      } as SignerInput),
    ).resolves.toEqual({})

    // 重新登录（另一 sessionKey）→ 仍复用同一设备 RSA，重新握手。
    store.setSession({
      accessToken: validAccessToken('third'),
      refreshToken: 'rt-third',
      sessionKey: SESSION_KEY,
      userName: 'third',
    })
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.lastChallengeBody).toMatchObject({ rsaPubKey: devicePublicKey, force: true })
    expect(server.attempts.challenge).toBe(3)
  })

  it('缺 sessionKey：ensure 拒绝（不降级单因子）；sign 无材料 / 无 sessionKey 拒绝', async () => {
    const { store, server, session } = createHarness({ sessionKey: '' })
    await expect(session.ensureSignMaterial(false)).rejects.toThrow(/sessionKey is missing/)
    expect(server.attempts.challenge).toBe(0)

    // 有会话、有 sessionKey，但 material 缺失（prepare 未 ensure）→ 拒绝，不静默减签。
    store.setSession({
      accessToken: validAccessToken(),
      refreshToken: 'rt-1',
      sessionKey: SESSION_KEY,
      userName: 'tester',
    })
    await expect(
      session.sign({
        method: 'GET',
        url: 'https://api.example/w/v1/system/user/me',
        path: '/system/user/me',
        headers: {},
        material: null,
        now: TEST_NOW,
      }),
    ).rejects.toThrow(/signing material is unavailable/)

    // 单因子 aesKey 可用也不允许在缺 sessionKey 时签名（post-auth 必须双因子）。
    store.setSession({
      accessToken: validAccessToken(),
      refreshToken: 'rt-1',
      sessionKey: '',
      userName: 'tester',
    })
    await expect(
      session.sign({
        method: 'GET',
        url: 'https://api.example/w/v1/system/user/me',
        path: '/system/user/me',
        headers: {},
        material: { aesKey: AES_KEY, hkdfInfo: HKDF_INFO },
        now: TEST_NOW,
      }),
    ).rejects.toThrow(/sessionKey is missing/)
  })

  it('recoverCrypto：业务 40012 → 失效 + 重新握手后返回 true；握手路径 / 40011 / 其它码 → false', async () => {
    const { server, session } = createHarness()
    await session.ensureSignMaterial(false)

    const recovery = (path: string, code: number) =>
      ({
        state: {},
        error: Object.assign(new Error('e'), { code }),
        method: 'GET',
        path,
      }) as unknown as CryptoRecoveryInput

    await expect(session.recoverCrypto(recovery('/system/user/me', 40011))).resolves.toBe(false)
    await expect(session.recoverCrypto(recovery(SecurityRoutes.SIGN_AES_KEY, 40012))).resolves.toBe(
      false,
    )
    await expect(session.recoverCrypto(recovery('/auth/refresh', 40012))).resolves.toBe(false)
    expect(server.attempts.challenge).toBe(1)

    await expect(session.recoverCrypto(recovery('/system/user/me', 40012))).resolves.toBe(true)
    expect(server.attempts).toEqual({ challenge: 2, initial: 2, aesKey: 2 })
  })

  it('resetDeviceIdentity：清安全槽 + 内存材料；下次 ensure 生成新的设备 RSA 并 force 登记', async () => {
    const { store, server, session, fake } = createHarness()
    await session.ensureSignMaterial(false)
    const firstPublicKey = fake.getLastPublicKey()
    expect(store.getDeviceRsaKey()).not.toBeNull()

    await session.resetDeviceIdentity()
    expect(store.getDeviceRsaKey()).toBeNull()
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(fake.getLastPublicKey()).not.toBe(firstPublicKey)
    expect(server.lastChallengeBody).toMatchObject({
      rsaPubKey: fake.getLastPublicKey(),
      force: true,
    })
    expect(server.attempts.challenge).toBe(2)
  })

  it('旧 signKey 凭证不再写入 / 不再调用（只出现 challenge / initial / aes-key 三个端点）', async () => {
    const { storage, server, session } = createHarness()
    await session.ensureSignMaterial(false)
    await session.ensureSignMaterial(true)

    expect(new Set(server.requests)).toEqual(
      new Set([
        SecurityRoutes.SIGN_CHALLENGE,
        SecurityRoutes.SIGN_INITIAL,
        SecurityRoutes.SIGN_AES_KEY,
      ]),
    )
    expect(server.requests).not.toContain('/security/sign/miniapp/key')
    expect(server.requests).not.toContain(AuthRoutes.REFRESH)
    // 密钥材料只落在设备 RSA 安全槽（旧 signKey 槽已删除）。
    expect(storage.getItem(SESSION_STORAGE_KEYS.DEVICE_RSA_KEY)).toContain('BEGIN PRIVATE KEY')
  })
})

describe('r2-b：旧私钥 proof / 丢钥自动 reset', () => {
  const PREVIOUS_CHALLENGE = Buffer.from('previous-nonce', 'utf8').toString('base64')

  it('challenge 带 previousChallenge 且旧私钥可解 → initial 带 previousNonce（不 reset）', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.canDecryptPrevious = true
    const { session } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.requests).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(server.lastInitialBody).toMatchObject({
      force: true,
      nonce: server.nonce,
      previousNonce: 'previous-nonce',
    })
    expect(server.resetCount).toBe(0)
  })

  it('previousChallenge 解不开（旧私钥丢失）→ 自动 POST /security/sign/reset → 首次登记 → aesKey 成功', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.previousChallengeOnFirstChallengeOnly = true
    server.canDecryptPrevious = false
    const { session } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.events).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_RESET,
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(server.resetBodies).toEqual([{}])
    expect(server.lastInitialBody).not.toHaveProperty('previousNonce')
    expect(server.attempts).toEqual({ challenge: 2, initial: 1, aesKey: 1 })
  })

  it('reset 被拒（40119 缺高敏验证）→ 原样抛出，不循环重试', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.canDecryptPrevious = false
    server.failNext(SecurityRoutes.SIGN_RESET, 40119)
    const { session } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({ code: 40119 })
    expect(server.events).toEqual([SecurityRoutes.SIGN_CHALLENGE, SecurityRoutes.SIGN_RESET])
    expect(server.resetCount).toBe(1)
    expect(server.attempts.challenge).toBe(1)
  })

  it('reset 后再次要求旧 proof（异常服务端）→ 抛 old-key-proof-required，不二次 reset', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.previousChallengeOnFirstChallengeOnly = false
    server.canDecryptPrevious = false
    const { session } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({
      code: 'old-key-proof-required',
    })
    expect(server.resetCount).toBe(1)
    expect(server.attempts.challenge).toBe(2)
    expect(server.attempts.initial).toBe(0)
  })

  it('显式 resetSigningKey({method, credential})：reset body 带凭据 → 重握手成功', async () => {
    const server = createFakeServer()
    const { session } = createHarness({ server })

    await expect(
      session.resetSigningKey({ method: 'mfa', credential: '123456' }),
    ).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.resetBodies).toEqual([{ method: 'mfa', credential: '123456' }])
    expect(server.events).toEqual([
      SecurityRoutes.SIGN_RESET,
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
  })

  it('reset 40119 后同一会话再次 ensure：不再自动 reset（有界），抛 SignKeyResetRequiredError', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.canDecryptPrevious = false
    server.failNext(SecurityRoutes.SIGN_RESET, 40119)
    const { session } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({ code: 40119 })
    expect(server.resetCount).toBe(1)

    // 第二个 / 第三个签名请求：挑战仍带旧公钥密文，但本会话的自动 reset 已失败 → 直接抛
    // 恢复错误（带 40119 的恢复需求），**不再**打 SIGN_RESET（不烧 8 次/60s 限流）。
    await expect(session.ensureSignMaterial(false)).rejects.toBeInstanceOf(
      SignKeyResetRequiredError,
    )
    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({
      code: 'sign-key-reset-required',
      requirement: { reason: 'step-up-required', availableMethods: null, code: 40119 },
    })
    expect(server.resetCount).toBe(1)
    expect(server.events.filter((url) => url === SecurityRoutes.SIGN_RESET)).toHaveLength(1)
    expect(server.attempts.challenge).toBe(3)
    expect(server.attempts.initial).toBe(0)
  })

  it('重新登录（新 sessionKey）解除自动 reset 闸门：允许再次自动 reset 并成功', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.canDecryptPrevious = false
    server.failNext(SecurityRoutes.SIGN_RESET, 40119)
    server.clearPreviousChallengeOnReset = true
    const { session, store } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({ code: 40119 })
    expect(server.resetCount).toBe(1)

    // 重新登录 = 新 sessionKey（fresh-login 证明由服务端判定）→ 闸门失效 → 自动 reset 成功。
    store.setSession({
      accessToken: validAccessToken('tester'),
      refreshToken: 'rt-new',
      sessionKey: OTHER_SESSION_KEY,
      userName: 'tester',
    })
    await expect(session.ensureSignMaterial(false)).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.resetCount).toBe(2)
    expect(server.resetBodies).toEqual([{}, {}])
    expect(server.lastInitialBody).not.toHaveProperty('previousNonce')
  })

  it('显式 reset 失败不清闸门；成功后才清闸并重新登记（不伪造成功）', async () => {
    const server = createFakeServer()
    server.previousChallenge = PREVIOUS_CHALLENGE
    server.canDecryptPrevious = false
    server.failNext(SecurityRoutes.SIGN_RESET, 40119)
    const { session } = createHarness({ server })

    await expect(session.ensureSignMaterial(false)).rejects.toMatchObject({ code: 40119 })
    expect(server.resetCount).toBe(1)

    // 错码：服务端 40000 → 恢复页可重试；闸门保持，普通请求仍直接抛恢复错误（不再自动 reset）。
    server.failNext(SecurityRoutes.SIGN_RESET, 40000)
    await expect(
      session.resetSigningKey({ method: 'mfa', credential: '000000' }),
    ).rejects.toMatchObject({ code: 40000 })
    expect(server.resetBodies.at(-1)).toEqual({ method: 'mfa', credential: '000000' })
    await expect(session.ensureSignMaterial(false)).rejects.toBeInstanceOf(
      SignKeyResetRequiredError,
    )
    expect(server.resetCount).toBe(2)

    // 对码：reset 成功（server 清旧公钥）→ 清闸 → 首次登记 → 取 aesKey。
    server.clearPreviousChallengeOnReset = true
    await expect(
      session.resetSigningKey({ method: 'mfa', credential: '123456' }),
    ).resolves.toMatchObject({ aesKey: AES_KEY })
    expect(server.resetCount).toBe(3)
    expect(server.resetBodies.at(-1)).toEqual({ method: 'mfa', credential: '123456' })
    expect(server.attempts).toMatchObject({ challenge: 3, initial: 1, aesKey: 1 })
    expect(server.lastInitialBody).not.toHaveProperty('previousNonce')
  })
})
