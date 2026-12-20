import type {
  SessionKeyManagerOptions,
  SessionKeyP256Provider,
  SessionKeySignedHeaders,
  SessionKeyTelemetryEvent,
  StoredSessionKey,
} from './index'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, verify as nodeVerify } from 'node:crypto'
import { createP256Provider } from '@walnut/crypto-sdk/p256'
import { buildSignV3Raw, parseSignV3Envelope } from '@walnut/sign-sdk/protocol'
import { describe, expect, it } from 'vitest'
import { createMockSessionKeyServer } from './__tests__/mock-backend'
import {
  createMemorySessionKeyStore,
  createSessionKeyManager,
  isSessionKeyError,
  readPendingRotation,
  SessionKeyError,
  toSessionKeyLogView,
  toSessionKeyPublicRecord,
  validateStoredSessionKey,
} from './index'

const SID = '0123456789abcdef0123456789abcdef'
const SID_B = 'fedcba9876543210fedcba9876543210'
const UA = 'WalnutTest/1.0 (Node 24)'
const NOW = 1_766_000_000_000
const NONCE_A = 'a'.repeat(32)
const NONCE_B = 'b'.repeat(32)

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function setup(
  options: {
    sid?: string
    freshLoginUntil?: number
    now?: () => number
    manager?: Partial<SessionKeyManagerOptions>
  } = {},
) {
  const sid = options.sid ?? SID
  const server = createMockSessionKeyServer({
    sid,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.freshLoginUntil === undefined ? {} : { freshLoginUntil: options.freshLoginUntil }),
  })
  const store = createMemorySessionKeyStore()
  const events: SessionKeyTelemetryEvent[] = []
  const provider = createP256Provider()
  // 编译期：真实 crypto-sdk P256Provider（WebCrypto / pure-JS 同形）结构兼容注入端口。
  const providerCompatibility: SessionKeyP256Provider = provider
  void providerCompatibility
  const manager = createSessionKeyManager({
    provider,
    store,
    transport: server.transport,
    telemetry: {
      onEvent: (event) => events.push(event),
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    ...options.manager,
  })
  return { sid, server, store, events, provider, manager }
}

async function captureError(promise: Promise<unknown>): Promise<SessionKeyError> {
  try {
    await promise
  } catch (error) {
    expect(isSessionKeyError(error)).toBe(true)
    return error as SessionKeyError
  }
  throw new Error('expected the operation to reject')
}

function verifyCanonical(
  spki: string,
  raw: string,
  headers: SessionKeySignedHeaders,
): { kid: string; signature: string } {
  const parsed = parseSignV3Envelope(headers['X-Sign'])
  expect(parsed).not.toBeNull()
  const kid = parsed!.kid
  const signature = parsed!.signature
  const ok = nodeVerify(
    'sha256',
    Buffer.from(raw, 'utf8'),
    {
      key: createPublicKey({
        key: Buffer.from(spki, 'base64url'),
        format: 'der',
        type: 'spki',
      }),
      dsaEncoding: 'ieee-p1363',
    } as never,
    Buffer.from(signature, 'base64url'),
  )
  expect(ok).toBe(true)
  return { kid, signature }
}

async function registerAndLoad(
  ctx: ReturnType<typeof setup>,
): Promise<{ record: StoredSessionKey; headers: SessionKeySignedHeaders }> {
  await ctx.manager.ensureRegistered(ctx.sid)
  const record = await ctx.store.load(ctx.sid)
  expect(record).not.toBeNull()
  return { record: record!, headers: {} as SessionKeySignedHeaders }
}

describe('ensureRegistered — challenge → PoP → register（真实 WebCrypto / ES256）', () => {
  it('首次 ensure 登记成功；记录 active；重复 ensure 幂等复用（不重取 challenge）', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    expect(first).toMatchObject({ sid: SID, reused: false, registered: true })
    expect(first.kid).toMatch(/^sk1-[\w-]{16}$/)
    expect(ctx.server.counts).toMatchObject({ challenge: 1, register: 1 })
    expect(ctx.server.server.state).toBe('active')
    expect(ctx.server.server.activeKid).toBe(first.kid)

    const record = await ctx.store.load(SID)
    expect(record).not.toBeNull()
    expect(record).toMatchObject({ v: 1, sid: SID, kid: first.kid, alg: 'ES256', state: 'active' })
    expect(validateStoredSessionKey(record, SID)).toEqual([])
    expect(record!.rotation).toBeUndefined()

    const active = await ctx.manager.getActive(SID)
    expect(active).toMatchObject({ sid: SID, kid: first.kid, state: 'active' })
    expect('material' in (active as object)).toBe(false)
    expect(await ctx.manager.getActiveKid(SID)).toBe(first.kid)

    const second = await ctx.manager.ensureRegistered(SID)
    expect(second).toEqual({ sid: SID, kid: first.kid, reused: true, registered: false })
    expect(ctx.server.counts).toMatchObject({ challenge: 1, register: 1 })
    expect(
      ctx.events.filter((e) => e.operation === 'ensure' && e.outcome === 'success'),
    ).toHaveLength(2)
  })

  it('并发 ensure 单飞：共享同一个 Promise，只 challenge / register 一次', async () => {
    const ctx = setup()
    const results = await Promise.all(
      Array.from({ length: 6 }, () => ctx.manager.ensureRegistered(SID)),
    )
    expect(new Set(results.map((r) => r.kid)).size).toBe(1)
    expect(results[0]).toMatchObject({ registered: true, reused: false })
    // 单飞共享同一 Promise：每个等待者看到同一结果对象。
    expect(new Set(results).size).toBe(1)
    expect(ctx.server.counts).toMatchObject({ challenge: 1, register: 1 })
    expect(ctx.events.filter((e) => e.operation === 'ensure')).toHaveLength(1)
  })

  it('两个 manager 共享 store（CAS + 幂等 register，模拟多标签）：只生成一个有效 key，全部采用 winner', async () => {
    const server = createMockSessionKeyServer({ sid: SID })
    const store = createMemorySessionKeyStore()
    const provider = createP256Provider()
    const base = createSessionKeyManager({
      provider,
      store,
      transport: server.transport,
      now: () => NOW,
    })
    // 让第二个实例也走同一 provider（真实 keygen）。
    const other = createSessionKeyManager({
      provider,
      store,
      transport: server.transport,
      now: () => NOW,
    })
    const [a, b] = await Promise.all([base.ensureRegistered(SID), other.ensureRegistered(SID)])
    expect(a.kid).toBe(b.kid)
    expect(server.server.state).toBe('active')
    expect(server.server.activeKid).toBe(a.kid)
    // 只有一个 winner 被登记（同 kid / SPKI 的重复 register 幂等 200）；challenge 各自取了但 key 唯一。
    expect(server.counts.register).toBeLessThanOrEqual(2)
    expect(server.server.keys.size).toBe(1)
    const record = await store.load(SID)
    expect(record!.kid).toBe(a.kid)
    expect(record!.state).toBe('active')
  })

  it('register 40128 自动换 challenge 重试一次后成功', async () => {
    const ctx = setup()
    ctx.server.failNextCode('register', 40128, 'challenge_used')
    const result = await ctx.manager.ensureRegistered(SID)
    expect(result.registered).toBe(true)
    expect(ctx.server.counts).toMatchObject({ challenge: 2, register: 2 })
    expect(ctx.server.server.activeKid).toBe(result.kid)
    expect((await ctx.store.load(SID))!.state).toBe('active')
  })

  it('register 连续 40128 → challenge-rejected；保留 pending 不签名；下次 ensure 重试同一 key 成功', async () => {
    const ctx = setup()
    ctx.server.failNextCode('register', 40128, 'pop_invalid')
    ctx.server.failNextCode('register', 40128, 'pop_invalid')
    const error = await captureError(ctx.manager.ensureRegistered(SID))
    expect(error).toMatchObject({
      code: 'challenge-rejected',
      serverCode: 40128,
      retryable: true,
      operation: 'ensure',
    })
    expect(ctx.server.counts).toMatchObject({ challenge: 2, register: 2 })
    expect(ctx.server.server.state).toBe('none')

    const pending = await ctx.store.load(SID)
    expect(pending).toMatchObject({ state: 'pending', kid: pending!.kid })
    expect(await ctx.manager.getActive(SID)).toBeNull()
    expect(await ctx.manager.getActiveKid(SID)).toBeNull()
    const noKey = await captureError(
      ctx.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    )
    expect(noKey).toMatchObject({ code: 'no-key', reason: 'registration-pending' })

    const retried = await ctx.manager.ensureRegistered(SID)
    expect(retried).toMatchObject({ kid: pending!.kid, reused: false, registered: true })
    expect(ctx.server.counts).toMatchObject({ challenge: 3, register: 3 })
    expect(await ctx.manager.getActiveKid(SID)).toBe(pending!.kid)
    expect((await ctx.store.load(SID))!.state).toBe('active')
  })

  it('register 40127 register_not_fresh → register-rejected（不换新 key、不签名、服务端仍 none）', async () => {
    const ctx = setup({ freshLoginUntil: 0 })
    const error = await captureError(ctx.manager.ensureRegistered(SID))
    expect(error).toMatchObject({
      code: 'register-rejected',
      serverCode: 40127,
      reason: 'register_not_fresh',
      retryable: false,
      operation: 'ensure',
    })
    expect(ctx.server.counts.register).toBe(1)
    expect(ctx.server.server.state).toBe('none')
    const pending = await ctx.store.load(SID)
    expect(pending).toMatchObject({ state: 'pending' })
    expect(await ctx.manager.getActive(SID)).toBeNull()
    const noKey = await captureError(
      ctx.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    )
    expect(noKey.code).toBe('no-key')
  })

  it('register 40127 already_registered（本地无 key、服务端已有）→ 不能静默接管；pending 不用于签名', async () => {
    const ctx = setup()
    // 先让另一个 manager 在服务端登记成功。
    const otherServer = ctx.server
    const winner = createSessionKeyManager({
      provider: ctx.provider,
      store: createMemorySessionKeyStore(),
      transport: otherServer.transport,
      now: () => NOW,
    })
    const first = await winner.ensureRegistered(SID)
    // 新的空 store（模拟本地 key 丢失）再 ensure：服务端 active → 40127 already_registered。
    const lostStore = createMemorySessionKeyStore()
    const lostManager = createSessionKeyManager({
      provider: ctx.provider,
      store: lostStore,
      transport: otherServer.transport,
      now: () => NOW,
    })
    const error = await captureError(lostManager.ensureRegistered(SID))
    expect(error).toMatchObject({
      code: 'register-rejected',
      serverCode: 40127,
      reason: 'already_registered',
      retryable: false,
    })
    expect(otherServer.server.activeKid).toBe(first.kid)
    expect(otherServer.server.keys.size).toBe(1)
    const pending = await lostStore.load(SID)
    expect(pending).toMatchObject({ state: 'pending' })
    expect(pending!.kid).not.toBe(first.kid)
    await expect(
      lostManager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    ).rejects.toMatchObject({ code: 'no-key' })
  })
})

describe('signRequest — v3 头、共享 canonical、独立验签', () => {
  it('产出 v3 头，canonical 逐字节等于共享 buildSignV3Raw，Node crypto 独立验签通过', async () => {
    const ctx = setup()
    const { record } = await registerAndLoad(ctx)
    const headers = await ctx.manager.signRequest(SID, {
      method: 'POST',
      path: '/auth/example',
      query: 'a=1&b=%E4%B8%AD',
      contentType: 'application/json; charset=utf-8',
      wireBody: '{"x":1,"中":"文"}',
      ticketId: 'ticket-123',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    expect(headers['X-Sign-Version']).toBe('3')
    expect(headers['X-Timestamp']).toBe(String(NOW))
    expect(headers['X-Nonce']).toBe(NONCE_A)
    expect(headers['X-Sign-Ticket']).toBe('ticket-123')
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)

    const raw = buildSignV3Raw({
      method: 'POST',
      path: '/auth/example',
      query: 'a=1&b=%E4%B8%AD',
      contentType: 'application/json; charset=utf-8',
      bodySha256Hex: sha256Hex('{"x":1,"中":"文"}'),
      timestamp: NOW,
      nonce: NONCE_A,
      kid: record.kid,
      sid: SID,
      ticketId: 'ticket-123',
      ua: UA,
    })
    const { kid } = verifyCanonical(record.spki, raw, headers)
    expect(kid).toBe(record.kid)

    // 独立校验 body hash 是对实际 wire 文本（UTF-8 字节）取 SHA-256。
    expect(sha256Hex('{"x":1,"中":"文"}')).toHaveLength(64)
  })

  it('每次签名生成新的 timestamp + nonce（重放不沿用旧头）；未提供则使用 CSPRNG', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    const one = await ctx.manager.signRequest(SID, { method: 'GET', path: '/me', ua: UA })
    const two = await ctx.manager.signRequest(SID, { method: 'GET', path: '/me', ua: UA })
    expect(one['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(two['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(one['X-Nonce']).not.toBe(two['X-Nonce'])
    expect(one['X-Sign']).not.toBe(two['X-Sign'])
    expect(one['X-Timestamp']).toMatch(/^\d+$/)
    const record = (await ctx.store.load(SID))!
    for (const headers of [one, two]) {
      const raw = buildSignV3Raw({
        method: 'GET',
        path: '/me',
        bodySha256Hex: sha256Hex(''),
        timestamp: Number(headers['X-Timestamp']),
        nonce: headers['X-Nonce'],
        kid: record.kid,
        sid: SID,
        ua: UA,
      })
      verifyCanonical(record.spki, raw, headers)
    }
  })

  it('body → wire JSON 归一；无 body = 空串 hash；query 可来自 path；headers 读 ticket / content-type', async () => {
    const ctx = setup()
    const { record } = await registerAndLoad(ctx)
    const headers = await ctx.manager.signRequest(SID, {
      method: 'post',
      path: '/items?x=1&y=%E4%B8%AD',
      body: { b: 2, a: 1, d: new Date(0) },
      headers: {
        'content-type': 'application/json',
        'x-sign-ticket': 'ticket-from-header',
      },
      ua: UA,
      now: NOW,
      nonce: NONCE_B,
    })
    expect(headers['X-Sign-Ticket']).toBe('ticket-from-header')
    const raw = buildSignV3Raw({
      method: 'POST',
      path: '/items',
      query: 'x=1&y=%E4%B8%AD',
      contentType: 'application/json',
      bodySha256Hex: sha256Hex(JSON.stringify({ b: 2, a: 1, d: new Date(0) })),
      timestamp: NOW,
      nonce: NONCE_B,
      kid: record.kid,
      sid: SID,
      ticketId: 'ticket-from-header',
      ua: UA,
    })
    verifyCanonical(record.spki, raw, headers)

    const empty = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '',
      wireBody: '',
      ua: UA,
      now: NOW + 1,
      nonce: NONCE_A,
    })
    expect(empty['X-Sign-Ticket']).toBeUndefined()
    const rawEmpty = buildSignV3Raw({
      method: 'GET',
      path: '/',
      bodySha256Hex: sha256Hex(''),
      timestamp: NOW + 1,
      nonce: NONCE_A,
      kid: record.kid,
      sid: SID,
      ua: UA,
    })
    verifyCanonical(record.spki, rawEmpty, empty)
  })

  it('createSigner：读当前 sid / 默认 UA / 时钟 / nonce；无会话与非法 sid 明确报错', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    let currentSid: string | null = null
    let tick = 0
    let nonceIndex = 0
    const signer = ctx.manager.createSigner({
      getSid: () => currentSid,
      ua: UA,
      now: () => NOW + tick++,
      nonce: () => (nonceIndex++ === 0 ? NONCE_A : NONCE_B),
    })
    await expect(signer.sign({ method: 'GET', path: '/me' })).rejects.toMatchObject({
      code: 'no-key',
      reason: 'no-session',
    })
    currentSid = 'not-a-sid'
    await expect(signer.sign({ method: 'GET', path: '/me' })).rejects.toMatchObject({
      code: 'invalid-input',
      reason: 'invalid-sid',
    })
    expect(() => ctx.manager.createSigner({ getSid: () => SID, ua: '' })).toThrowError(
      SessionKeyError,
    )

    currentSid = SID
    const one = await signer.sign({ method: 'GET', path: '/me', ticketId: 't-1' })
    const two = await signer.sign({
      method: 'GET',
      path: '/me',
      ua: 'OtherUA/2.0',
      now: NOW + 99,
      nonce: 'c'.repeat(32),
    })
    expect(one['X-Timestamp']).toBe(String(NOW))
    expect(one['X-Nonce']).toBe(NONCE_A)
    expect(one['X-Sign-Ticket']).toBe('t-1')
    expect(two['X-Timestamp']).toBe(String(NOW + 99))
    expect(two['X-Nonce']).toBe('c'.repeat(32))
    expect(two['X-Sign-Ticket']).toBeUndefined()
    const record = (await ctx.store.load(SID))!
    verifyCanonical(
      record.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/me',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: record.kid,
        sid: SID,
        ticketId: 't-1',
        ua: UA,
      }),
      one,
    )
    verifyCanonical(
      record.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/me',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW + 99,
        nonce: 'c'.repeat(32),
        kid: record.kid,
        sid: SID,
        ua: 'OtherUA/2.0',
      }),
      two,
    )
  })

  it('cSPRNG / nonce 不可用或非法 → random-unavailable（不回退 Math.random）', async () => {
    const ctx = setup({
      manager: {
        randomBytes: () => {
          throw new Error('wx.getRandomValues exhausted')
        },
      },
    })
    await ctx.manager.ensureRegistered(SID)
    const rngError = await captureError(
      ctx.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    )
    expect(rngError).toMatchObject({ code: 'random-unavailable', retryable: true })

    const bad = setup({ manager: { nonce: () => 'NOT_HEX' } })
    await bad.manager.ensureRegistered(SID)
    const nonceError = await captureError(
      bad.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    )
    expect(nonceError).toMatchObject({ code: 'random-unavailable', reason: 'invalid-nonce' })

    const badLen = setup({ manager: { randomBytes: () => new Uint8Array(4) } })
    await badLen.manager.ensureRegistered(SID)
    const lenError = await captureError(
      badLen.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    )
    expect(lenError.code).toBe('random-unavailable')
  })
})

describe('rotate — 新 PoP + 旧 proof；失败回滚；崩溃恢复', () => {
  it('成功：新 kid 生效、旧 kid retiring、本地记录切换；之后签名用新 key 且独立验签通过', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const oldRecord = (await ctx.store.load(SID))!
    const result = await ctx.manager.rotate(SID)
    expect(result.kid).not.toBe(first.kid)
    expect(result.previousKid).toBe(first.kid)
    expect(result.previousRetireAt).toBe(ctx.server.server.previousRetireAt)
    expect(ctx.server.counts.rotate).toBe(1)
    expect(ctx.server.server.activeKid).toBe(result.kid)
    expect(ctx.server.server.previousKid).toBe(first.kid)
    const oldKey = ctx.server.server.keys.get(first.kid)!
    expect(oldKey.state).toBe('retiring')
    expect(oldKey.retireAt).toBe(result.previousRetireAt)

    const record = (await ctx.store.load(SID))!
    expect(record.kid).toBe(result.kid)
    expect(record.kid).not.toBe(oldRecord.kid)
    expect(record.spki).not.toBe(oldRecord.spki)
    expect(record.state).toBe('active')
    expect(record.rotation).toBeUndefined()
    expect(await ctx.manager.getActiveKid(SID)).toBe(result.kid)

    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/after-rotate',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    const raw = buildSignV3Raw({
      method: 'GET',
      path: '/after-rotate',
      bodySha256Hex: sha256Hex(''),
      timestamp: NOW,
      nonce: NONCE_A,
      kid: result.kid,
      sid: SID,
      ua: UA,
    })
    verifyCanonical(record.spki, raw, headers)
  })

  it('rotate 40127 → 回滚在途候选，旧 key 仍可签名；随后可再次 rotate 成功', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    const before = (await ctx.store.load(SID))!
    ctx.server.failNextCode('rotate', 40127, 'rotation_in_progress')
    const error = await captureError(ctx.manager.rotate(SID))
    expect(error).toMatchObject({
      code: 'rotation-in-progress',
      serverCode: 40127,
      reason: 'rotation_in_progress',
      retryable: true,
      operation: 'rotate',
    })
    const after = (await ctx.store.load(SID))!
    expect(after.kid).toBe(before.kid)
    expect(after.rotation).toBeUndefined()
    expect(await ctx.manager.getActiveKid(SID)).toBe(before.kid)
    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/still-old',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    verifyCanonical(
      after.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/still-old',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: before.kid,
        sid: SID,
        ua: UA,
      }),
      headers,
    )
    expect(ctx.server.server.activeKid).toBe(before.kid)

    const retried = await ctx.manager.rotate(SID)
    expect(retried.kid).not.toBe(before.kid)
    expect(ctx.server.server.activeKid).toBe(retried.kid)
    expect((await ctx.store.load(SID))!.rotation).toBeUndefined()
  })

  it('rotate 40128 → 自动换 challenge 重试一次；连续两次失败 → 回滚并 challenge-rejected', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    ctx.server.failNextCode('rotate', 40128, 'challenge_used')
    const ok = await ctx.manager.rotate(SID)
    expect(ok.kid).not.toBe(ok.previousKid)
    expect(ctx.server.counts.rotate).toBe(2)
    expect(ctx.server.server.activeKid).toBe(ok.kid)
    expect((await ctx.store.load(SID))!.rotation).toBeUndefined()

    const ctx2 = setup()
    const before = await ctx2.manager.ensureRegistered(SID)
    ctx2.server.failNextCode('rotate', 40128, 'pop_invalid')
    ctx2.server.failNextCode('rotate', 40128, 'previous_proof_invalid')
    const error = await captureError(ctx2.manager.rotate(SID))
    expect(error).toMatchObject({
      code: 'challenge-rejected',
      serverCode: 40128,
      operation: 'rotate',
      retryable: true,
    })
    expect(ctx2.server.counts.rotate).toBe(2)
    const record = (await ctx2.store.load(SID))!
    expect(record.kid).toBe(before.kid)
    expect(record.rotation).toBeUndefined()
    expect(ctx2.server.server.activeKid).toBe(before.kid)
    const still = await ctx2.manager.signRequest(SID, {
      method: 'GET',
      path: '/after-failure',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    verifyCanonical(
      record.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/after-failure',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: before.kid,
        sid: SID,
        ua: UA,
      }),
      still,
    )
  })

  it('reconcile：服务端已接受 rotate 但本地未提交（崩溃窗口）→ 提升在途候选并用新 key 签名', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const old = (await ctx.store.load(SID))!
    // 直接在本地记录上模拟“staged rotation 已落盘、崩溃前未 commit”。
    const fresh = await ctx.provider.generateKeyPair({ extractablePrivate: false })
    const staged: StoredSessionKey = {
      ...old,
      rotation: {
        kid: fresh.kid,
        alg: 'ES256',
        spki: fresh.spki,
        fp: fresh.fp,
        createdAt: NOW,
        expiresAt: NOW + 86_400_000,
        material: fresh.privateKey,
        previousKid: old.kid,
        startedAt: NOW,
      },
    }
    expect(await ctx.store.replace(old.kid, staged)).toBe(true)
    // 服务端状态模拟 rotate 已成功：active = 新 kid，旧 kid retiring。
    const oldKey = ctx.server.server.keys.get(first.kid)!
    oldKey.state = 'retiring'
    oldKey.retireAt = NOW + 120_000
    ctx.server.server.keys.set(fresh.kid, { spki: fresh.spki, state: 'active', retireAt: null })
    ctx.server.server.activeKid = fresh.kid
    ctx.server.server.previousKid = first.kid
    ctx.server.server.previousRetireAt = NOW + 120_000

    const reconciled = await ctx.manager.reconcile(SID)
    expect(reconciled).toMatchObject({
      local: 'active',
      activeKid: fresh.kid,
      changed: true,
      keyLost: false,
      needsRelogin: false,
    })
    const promoted = (await ctx.store.load(SID))!
    expect(promoted.kid).toBe(fresh.kid)
    expect(promoted.rotation).toBeUndefined()
    expect(readPendingRotation(staged)).not.toBeNull()

    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/promoted',
      ua: UA,
      now: NOW,
      nonce: NONCE_B,
    })
    const raw = buildSignV3Raw({
      method: 'GET',
      path: '/promoted',
      bodySha256Hex: sha256Hex(''),
      timestamp: NOW,
      nonce: NONCE_B,
      kid: fresh.kid,
      sid: SID,
      ua: UA,
    })
    verifyCanonical(fresh.spki, raw, headers)
  })

  it('reconcile：在途候选未被服务端接受 → 清掉 rotation，保留旧 active key；签名仍用旧 key', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const old = (await ctx.store.load(SID))!
    const fresh = await ctx.provider.generateKeyPair({ extractablePrivate: false })
    const staged: StoredSessionKey = {
      ...old,
      rotation: {
        kid: fresh.kid,
        alg: 'ES256',
        spki: fresh.spki,
        fp: fresh.fp,
        createdAt: NOW,
        expiresAt: NOW + 86_400_000,
        material: fresh.privateKey,
        previousKid: old.kid,
        startedAt: NOW,
      },
    }
    await ctx.store.replace(old.kid, staged)
    const reconciled = await ctx.manager.reconcile(SID)
    expect(reconciled).toMatchObject({
      local: 'active',
      activeKid: first.kid,
      changed: true,
      keyLost: false,
    })
    const record = (await ctx.store.load(SID))!
    expect(record.kid).toBe(first.kid)
    expect(record.rotation).toBeUndefined()
    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/old-still',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    verifyCanonical(
      record.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/old-still',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: first.kid,
        sid: SID,
        ua: UA,
      }),
      headers,
    )
  })

  it('ensure 遇到在途候选（崩溃后）→ best-effort reconcile 后复用 / 提升，不再重复 challenge', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const old = (await ctx.store.load(SID))!
    const fresh = await ctx.provider.generateKeyPair({ extractablePrivate: false })
    await ctx.store.replace(old.kid, {
      ...old,
      rotation: {
        kid: fresh.kid,
        alg: 'ES256',
        spki: fresh.spki,
        fp: fresh.fp,
        createdAt: NOW,
        expiresAt: NOW + 86_400_000,
        material: fresh.privateKey,
        previousKid: old.kid,
        startedAt: NOW,
      },
    })
    ctx.server.server.keys.get(first.kid)!.state = 'retiring'
    ctx.server.server.keys.set(fresh.kid, { spki: fresh.spki, state: 'active', retireAt: null })
    ctx.server.server.activeKid = fresh.kid
    const result = await ctx.manager.ensureRegistered(SID)
    expect(result).toMatchObject({ kid: fresh.kid, reused: true, registered: false })
    expect(ctx.server.counts).toMatchObject({ challenge: 1, register: 1 })
    expect((await ctx.store.load(SID))!.rotation).toBeUndefined()
  })
})

describe('revoke / clear / 会话变化', () => {
  it('revoke 成功：服务端 revoked、本地清空、tombstone 阻止再 ensure / sign；40127 幂等成功', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const result = await ctx.manager.revoke(SID)
    expect(result).toEqual({ sid: SID, revoked: true, alreadyRevoked: false, localCleared: true })
    expect(ctx.server.counts.revoke).toBe(1)
    expect(ctx.server.server.state).toBe('revoked')
    expect(await ctx.store.load(SID)).toBeNull()
    expect(await ctx.manager.getActive(SID)).toBeNull()
    await expect(ctx.manager.ensureRegistered(SID)).rejects.toMatchObject({
      code: 'session-revoked',
      retryable: false,
    })
    await expect(
      ctx.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    ).rejects.toMatchObject({ code: 'session-revoked' })
    expect(first.kid).not.toBe('')

    const ctx2 = setup()
    await ctx2.manager.ensureRegistered(SID)
    ctx2.server.server.state = 'revoked'
    const transport = ctx2.server.transport
    const failing = createSessionKeyManager({
      provider: ctx2.provider,
      store: ctx2.store,
      transport: {
        ...transport,
        revoke: async () =>
          Promise.reject(
            Object.assign(new Error('gone'), {
              code: 40127,
              meta: { reason: 'key_state_revoked' },
            }),
          ),
      },
      now: () => NOW,
    })
    const idempotent = await failing.revoke(SID)
    expect(idempotent).toMatchObject({ revoked: true, alreadyRevoked: true, localCleared: true })
    expect(await ctx2.store.load(SID)).toBeNull()
  })

  it('revoke 网络失败：本地 key 保留，仍可 ensure 复用 / 签名', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    ctx.server.failNext('revoke', Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }))
    const error = await captureError(ctx.manager.revoke(SID))
    expect(error).toMatchObject({ code: 'server-error', operation: 'revoke', retryable: true })
    expect(ctx.server.server.state).toBe('active')
    expect((await ctx.store.load(SID))!.kid).toBe(first.kid)
    expect((await ctx.manager.ensureRegistered(SID)).reused).toBe(true)
    await expect(
      ctx.manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    ).resolves.toMatchObject({ 'X-Sign-Version': '3' })
  })

  it('clear 在 ensure 在途时递增 generation：迟到结果作废、不复活本地记录', async () => {
    const ctx = setup()
    const original = ctx.server.transport
    let releaseRegister!: () => void
    let registerEntered!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseRegister = resolve
    })
    const entered = new Promise<void>((resolve) => {
      registerEntered = resolve
    })
    const transport = {
      ...original,
      async register(input: Parameters<typeof original.register>[0]) {
        registerEntered()
        await gate
        return original.register(input)
      },
    }
    const manager = createSessionKeyManager({
      provider: ctx.provider,
      store: ctx.store,
      transport,
      now: () => NOW,
    })
    const pendingEnsure = manager.ensureRegistered(SID)
    await entered
    await manager.clear(SID)
    releaseRegister()
    const error = await captureError(pendingEnsure)
    expect(error).toMatchObject({ code: 'session-changed', operation: 'ensure', retryable: false })
    expect(await ctx.store.load(SID)).toBeNull()
    expect(await manager.getActive(SID)).toBeNull()
    await expect(
      manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    ).rejects.toMatchObject({ code: 'no-key' })
  })

  it('clear 只清本地：服务端仍 active 时重新 ensure 被 40127 already_registered 拒绝（丢钥不能自动重登记）', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    await ctx.manager.clear(SID)
    expect(await ctx.store.load(SID)).toBeNull()
    expect(ctx.server.server.state).toBe('active')
    const error = await captureError(ctx.manager.ensureRegistered(SID))
    expect(error).toMatchObject({
      code: 'register-rejected',
      serverCode: 40127,
      reason: 'already_registered',
    })
    expect(ctx.server.server.activeKid).toBe(first.kid)
    expect((await ctx.store.load(SID))!.state).toBe('pending')
  })

  it('clearAllExcept / clearAll：按 sid 清理，不误删保留会话', async () => {
    const sharedStore = createMemorySessionKeyStore()
    const provider = createP256Provider()
    const serverA = createMockSessionKeyServer({ sid: SID })
    const serverB = createMockSessionKeyServer({ sid: SID_B })
    const managerA = createSessionKeyManager({
      provider,
      store: sharedStore,
      transport: serverA.transport,
    })
    const managerB = createSessionKeyManager({
      provider,
      store: sharedStore,
      transport: serverB.transport,
    })
    await managerA.ensureRegistered(SID)
    await managerB.ensureRegistered(SID_B)
    await managerB.clearAllExcept(SID_B)
    expect(await sharedStore.load(SID)).toBeNull()
    expect((await sharedStore.load(SID_B))?.state).toBe('active')
    expect(await managerB.getActiveKid(SID_B)).not.toBeNull()
    await managerB.clearAll()
    expect(await sharedStore.listSids()).toEqual([])
    // 另一个 manager 的在途 / 旧缓存不复活：A 的 ensure 仍能重新走（服务端 A 仍 active → already_registered）。
    await expect(managerA.ensureRegistered(SID)).rejects.toMatchObject({
      code: 'register-rejected',
      reason: 'already_registered',
    })
  })
})

describe('丢钥 / 损坏记录 / reconcile / 私钥不泄漏', () => {
  it('本地记录损坏（kid 与 SPKI 不一致 / sid 错配）→ key-lost；不生成新 key、不调 challenge', async () => {
    const ctx = setup()
    const { record } = await registerAndLoad(ctx)
    const corrupt: StoredSessionKey = { ...record, kid: 'sk1-AAAAAAAAAAAAAAAA' }
    expect(validateStoredSessionKey(corrupt, SID)).toContain('kid-mismatch')
    const store = createMemorySessionKeyStore([corrupt])
    const manager = createSessionKeyManager({
      provider: ctx.provider,
      store,
      transport: ctx.server.transport,
    })
    const error = await captureError(manager.ensureRegistered(SID))
    expect(error).toMatchObject({ code: 'key-lost', retryable: false })
    expect(error.reason).toContain('invalid-record')
    expect(ctx.server.counts.challenge).toBe(1) // 只有最初那次登记；损坏后没有新的 challenge
    await expect(manager.getActive(SID)).rejects.toMatchObject({ code: 'key-lost' })
    await expect(
      manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    ).rejects.toMatchObject({ code: 'key-lost' })

    const wrongSid: StoredSessionKey = { ...record, sid: SID_B }
    expect(validateStoredSessionKey(wrongSid, SID)).toContain('sid-mismatch')
    const baseStore2 = createMemorySessionKeyStore()
    const store2 = {
      ...baseStore2,
      load: async (sid: string) => (sid === SID ? wrongSid : null),
    }
    const manager2 = createSessionKeyManager({
      provider: ctx.provider,
      store: store2,
      transport: ctx.server.transport,
    })
    await expect(manager2.ensureRegistered(SID)).rejects.toMatchObject({ code: 'key-lost' })
  })

  it('reconcile：本地无记录 + 服务端 active → keyLost / needsRelogin；服务端 revoked → 清本地', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    await ctx.store.delete(SID)
    const lost = await ctx.manager.reconcile(SID)
    expect(lost).toMatchObject({
      local: 'none',
      activeKid: first.kid,
      keyLost: true,
      needsRelogin: true,
      changed: false,
    })

    const ctx2 = setup()
    await ctx2.manager.ensureRegistered(SID)
    ctx2.server.server.state = 'revoked'
    ctx2.server.server.activeKid = null
    const revoked = await ctx2.manager.reconcile(SID)
    expect(revoked).toMatchObject({
      local: 'none',
      keyLost: true,
      needsRelogin: true,
      changed: true,
    })
    expect(await ctx2.store.load(SID)).toBeNull()
  })

  it('reconcile：pending 记录 + 服务端 active 同 kid → 标 active；服务端已被别的 key 取代 → 本地清 / 丢钥', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const record = (await ctx.store.load(SID))!
    await ctx.store.replace(first.kid, { ...record, state: 'pending' })
    const reconciled = await ctx.manager.reconcile(SID)
    expect(reconciled).toMatchObject({ local: 'active', changed: true, keyLost: false })
    expect((await ctx.store.load(SID))!.state).toBe('active')

    // 服务端 active 变成另一个 key（本地不认识）→ pending 记录不可用，清掉。
    const other = await ctx.provider.generateKeyPair({ extractablePrivate: false })
    await ctx.store.replace(first.kid, { ...record, state: 'pending' })
    ctx.server.server.keys.set(other.kid, { spki: other.spki, state: 'active', retireAt: null })
    ctx.server.server.activeKid = other.kid
    const replaced = await ctx.manager.reconcile(SID)
    expect(replaced).toMatchObject({
      local: 'none',
      keyLost: true,
      needsRelogin: true,
      changed: true,
    })
    expect(await ctx.store.load(SID)).toBeNull()
  })

  it('webCrypto 私钥不可导出；记录 / 日志视图 / telemetry / 错误均不泄漏材料或 SPKI 全文', async () => {
    const ctx = setup()
    const { record } = await registerAndLoad(ctx)
    const material = record.material as { extractable?: boolean }
    expect(material.extractable).toBe(false)
    await expect(ctx.provider.exportPrivateKeyJwk(record.material as never)).rejects.toMatchObject({
      code: 'key-unavailable',
    })
    const serializedRecord = JSON.stringify(record)
    expect(serializedRecord).not.toContain('"d"')
    expect(serializedRecord).not.toContain('"kty"')
    expect(serializedRecord).not.toContain('"privateKey"')
    const serializedMaterial = JSON.stringify(record.material)
    expect(serializedMaterial).not.toContain('"d"')
    expect(serializedMaterial).not.toContain('"kty"')

    const logView = toSessionKeyLogView(record)
    expect(logView).toMatchObject({ kid: record.kid, alg: 'ES256', state: 'active' })
    expect(JSON.stringify(logView)).not.toContain(record.spki)
    expect(JSON.stringify(logView)).not.toContain(record.sid)
    expect('material' in logView).toBe(false)
    const publicView = toSessionKeyPublicRecord(record)
    expect('material' in publicView).toBe(false)
    expect(JSON.stringify(publicView)).not.toContain('material')

    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/visible',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    const parsed = parseSignV3Envelope(headers['X-Sign'])!
    const telemetryJson = JSON.stringify(ctx.events)
    expect(telemetryJson).not.toContain(record.spki)
    expect(telemetryJson).not.toContain(parsed.signature)
    expect(telemetryJson).not.toContain('mock-challenge')
    expect(telemetryJson).not.toContain(record.sid)
    expect(telemetryJson).not.toContain('ticket-')
    expect(ctx.events.some((e) => e.operation === 'sign' && e.kid === record.kid)).toBe(true)

    const error = await captureError(
      ctx.manager.signRequest(SID, { method: 'GET', path: '/x', ua: '' }),
    )
    expect(JSON.stringify(error.toJSON())).not.toContain(record.spki)
    expect(error.message).not.toContain(record.spki)
    expect('cause' in error.toJSON()).toBe(false)
  })

  it('telemetry / logger 抛错不影响主流程；locks 端口被调用，失败 → lock-unavailable', async () => {
    const server = createMockSessionKeyServer({ sid: SID })
    const store = createMemorySessionKeyStore()
    const provider = createP256Provider()
    const calls: string[] = []
    const manager = createSessionKeyManager({
      provider,
      store,
      transport: server.transport,
      locks: {
        async runExclusive(name, task) {
          calls.push(name)
          return task()
        },
      },
      telemetry: {
        onEvent() {
          throw new Error('metrics exploded')
        },
      },
      logger: {
        warn() {
          throw new Error('logger exploded')
        },
      },
    })
    await expect(manager.ensureRegistered(SID)).resolves.toMatchObject({ registered: true })
    expect(calls).toContain(`walnut:session-key:${SID}`)
    await expect(
      manager.signRequest(SID, { method: 'GET', path: '/x', ua: UA }),
    ).resolves.toMatchObject({ 'X-Sign-Version': '3' })

    const failingLock = createSessionKeyManager({
      provider,
      store: createMemorySessionKeyStore(),
      transport: createMockSessionKeyServer({ sid: SID }).transport,
      locks: {
        async runExclusive() {
          throw new Error('web locks unavailable')
        },
      },
    })
    const error = await captureError(failingLock.ensureRegistered(SID))
    expect(error).toMatchObject({ code: 'lock-unavailable', retryable: true, operation: 'ensure' })
  })
})

describe('v3R review 回归（V3R-02 / V3R-03 / V3R-04）', () => {
  it('v3R-02: 120s retiring 宽限内再 rotate → rotation-in-progress（retryable，不清 key / 会话）；宽限后可再 rotate', async () => {
    let clock = NOW
    const ctx = setup({ now: () => clock })
    await ctx.manager.ensureRegistered(SID)
    const rotated = await ctx.manager.rotate(SID)

    // 真实 server 规则：retiring 未过期时 challenge(rotate) 直接 40127 rotation_in_progress。
    await expect(ctx.server.transport.challenge({ purpose: 'rotate' })).rejects.toMatchObject({
      code: 40127,
      meta: { reason: 'rotation_in_progress' },
    })

    const blocked = await captureError(ctx.manager.rotate(SID))
    expect(blocked).toMatchObject({
      code: 'rotation-in-progress',
      serverCode: 40127,
      reason: 'rotation_in_progress',
      retryable: true,
      operation: 'rotate',
    })
    // 不清本地 key / 会话；active 仍是刚轮换出的新 key，旧 key 仍在服务端 retiring 宽限内。
    const record = (await ctx.store.load(SID))!
    expect(record.kid).toBe(rotated.kid)
    expect(record.rotation).toBeUndefined()
    expect(record.state).toBe('active')
    expect(await ctx.manager.getActiveKid(SID)).toBe(rotated.kid)
    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/grace',
      ua: UA,
      now: clock,
      nonce: NONCE_A,
    })
    verifyCanonical(
      record.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/grace',
        bodySha256Hex: sha256Hex(''),
        timestamp: clock,
        nonce: NONCE_A,
        kid: rotated.kid,
        sid: SID,
        ua: UA,
      }),
      headers,
    )

    clock += 120_001
    const again = await ctx.manager.rotate(SID)
    expect(again.previousKid).toBe(rotated.kid)
    expect(again.kid).not.toBe(rotated.kid)
    expect(ctx.server.server.activeKid).toBe(again.kid)
  })

  it('v3R-02: 40127 终态（key_state_revoked）仍是 rotate-rejected / retryable=false，不混入可重试分类', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    ctx.server.server.state = 'revoked'
    ctx.server.server.activeKid = null
    const error = await captureError(ctx.manager.rotate(SID))
    expect(error).toMatchObject({
      code: 'rotate-rejected',
      serverCode: 40127,
      reason: 'key_state_revoked',
      retryable: false,
      operation: 'rotate',
    })
    const record = (await ctx.store.load(SID))!
    expect(record.rotation).toBeUndefined()
    expect(record.state).toBe('active')
  })

  it('v3R-03: rotate 已提交但响应丢失 → rotate-ambiguous；保留 rotation 候选；下次 ensure 按 status 提升，不丢新私钥', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    ctx.server.failNextAfterCommit(
      'rotate',
      Object.assign(new Error('socket hang up after server commit'), { code: 'ECONNRESET' }),
    )
    const error = await captureError(ctx.manager.rotate(SID))
    expect(error).toMatchObject({
      code: 'rotate-ambiguous',
      reason: 'rotate-outcome-unknown',
      retryable: true,
      operation: 'rotate',
    })
    expect(error.serverCode).toBeUndefined()
    expect(error.message).not.toContain('socket hang up')

    // 关键：候选仍在（新私钥未丢）；服务端 activeKid 已是新 key，旧 key retiring。
    const staged = (await ctx.store.load(SID))!
    expect(staged.kid).toBe(first.kid)
    expect(staged.rotation).toBeDefined()
    const newKid = staged.rotation!.kid
    expect(newKid).not.toBe(first.kid)
    expect(ctx.server.server.activeKid).toBe(newKid)
    expect(ctx.server.server.keys.get(first.kid)!.state).toBe('retiring')

    const recovered = await ctx.manager.ensureRegistered(SID)
    expect(recovered).toMatchObject({ kid: newKid, reused: true, registered: false })
    // 恢复走 status 对齐，不重新 challenge / register。
    expect(ctx.server.counts).toMatchObject({ challenge: 2, register: 1, rotate: 1 })
    const promoted = (await ctx.store.load(SID))!
    expect(promoted).toMatchObject({ kid: newKid, state: 'active' })
    expect(promoted.rotation).toBeUndefined()

    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/after-lost-response',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    verifyCanonical(
      promoted.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/after-lost-response',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: newKid,
        sid: SID,
        ua: UA,
      }),
      headers,
    )
  })

  it('v3R-03: 歧义失败后直接 signRequest 也先 reconcile 提升新 key（不等 ensure / 重载）', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    ctx.server.failNextAfterCommit('rotate', new Error('timeout after server commit'))
    await captureError(ctx.manager.rotate(SID))
    const staged = (await ctx.store.load(SID))!
    const newKid = staged.rotation!.kid

    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/direct-sign-after-ambiguous',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    const promoted = (await ctx.store.load(SID))!
    expect(promoted.kid).toBe(newKid)
    expect(promoted.rotation).toBeUndefined()
    verifyCanonical(
      promoted.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/direct-sign-after-ambiguous',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: newKid,
        sid: SID,
        ua: UA,
      }),
      headers,
    )
  })

  it('v3R-03: 歧义后直接再 rotate → 先提升已提交的新 key，再因 retiring 返回 rotation-in-progress（不盲重试 / 不丢 key）', async () => {
    const ctx = setup()
    await ctx.manager.ensureRegistered(SID)
    ctx.server.failNextAfterCommit('rotate', new Error('timeout after server commit'))
    await captureError(ctx.manager.rotate(SID))
    const staged = (await ctx.store.load(SID))!
    const committedKid = staged.rotation!.kid

    const error = await captureError(ctx.manager.rotate(SID))
    expect(error).toMatchObject({
      code: 'rotation-in-progress',
      serverCode: 40127,
      reason: 'rotation_in_progress',
      retryable: true,
    })
    const record = (await ctx.store.load(SID))!
    expect(record.kid).toBe(committedKid)
    expect(record.rotation).toBeUndefined()
    expect(ctx.server.server.activeKid).toBe(committedKid)
    const headers = await ctx.manager.signRequest(SID, {
      method: 'GET',
      path: '/after-retry',
      ua: UA,
      now: NOW,
      nonce: NONCE_A,
    })
    verifyCanonical(
      record.spki,
      buildSignV3Raw({
        method: 'GET',
        path: '/after-retry',
        bodySha256Hex: sha256Hex(''),
        timestamp: NOW,
        nonce: NONCE_A,
        kid: committedKid,
        sid: SID,
        ua: UA,
      }),
      headers,
    )
  })

  it('v3R-03: 未提交的歧义失败（网络 / 5xx）也保留候选；随后 ensure 按 status 清候选并继续用旧 key', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)

    // 网络错误：服务端未收到 / 未提交。
    ctx.server.failNext(
      'rotate',
      Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' }),
    )
    const network = await captureError(ctx.manager.rotate(SID))
    expect(network).toMatchObject({ code: 'rotate-ambiguous', retryable: true })
    expect((await ctx.store.load(SID))!.rotation).toBeDefined()
    expect(ctx.server.server.activeKid).toBe(first.kid)

    const cleared = await ctx.manager.ensureRegistered(SID)
    expect(cleared).toMatchObject({ kid: first.kid, reused: true, registered: false })
    expect((await ctx.store.load(SID))!.rotation).toBeUndefined()

    // 5xx 业务码（50000）：同样属于歧义 → 保留候选，下一次 ensure 清理。
    ctx.server.failNext('rotate', {
      response: { status: 503, data: { code: 50000, meta: { reason: 'upstream_unavailable' } } },
    })
    const five = await captureError(ctx.manager.rotate(SID))
    expect(five).toMatchObject({
      code: 'rotate-ambiguous',
      serverCode: 50000,
      retryable: true,
      reason: 'rotate-outcome-unknown',
    })
    expect((await ctx.store.load(SID))!.rotation).toBeDefined()
    expect(ctx.server.server.activeKid).toBe(first.kid)
    await ctx.manager.ensureRegistered(SID)
    const record = (await ctx.store.load(SID))!
    expect(record.kid).toBe(first.kid)
    expect(record.rotation).toBeUndefined()
  })

  it('v3R-04: register 已提交但响应丢失 → 本地 pending；下次 ensure 自动按 status 对齐为 active（不再 40127 死锁）', async () => {
    const ctx = setup()
    ctx.server.failNextAfterCommit(
      'register',
      Object.assign(new Error('timeout after register commit'), { code: 'ETIMEDOUT' }),
    )
    const error = await captureError(ctx.manager.ensureRegistered(SID))
    expect(error).toMatchObject({ code: 'server-error', operation: 'ensure', retryable: true })

    const pending = (await ctx.store.load(SID))!
    expect(pending.state).toBe('pending')
    expect(ctx.server.server.state).toBe('active')
    expect(ctx.server.server.activeKid).toBe(pending.kid)
    // 真实 server 规则（mock 已收紧）：active 下 register challenge → 40127 already_registered。
    // 旧实现会在这里撞 40127 → register-rejected；现在 ensure 先 reconcile，不再走到 challenge。
    await expect(ctx.server.transport.challenge({ purpose: 'register' })).rejects.toMatchObject({
      code: 40127,
      meta: { reason: 'already_registered' },
    })

    const recovered = await ctx.manager.ensureRegistered(SID)
    expect(recovered).toMatchObject({ kid: pending.kid, reused: true, registered: false })
    const aligned = (await ctx.store.load(SID))!
    expect(aligned.state).toBe('active')
    expect(aligned.kid).toBe(pending.kid)
    expect(ctx.server.counts.register).toBe(1)
  })

  it('v3R-04: pending + server active 同 kid 且 status 暂时失败 → challenge 40127 后仍能按 status 对齐成功（adopt）', async () => {
    const ctx = setup()
    ctx.server.failNextAfterCommit('register', new Error('timeout after register commit'))
    await captureError(ctx.manager.ensureRegistered(SID))
    const pending = (await ctx.store.load(SID))!
    expect(pending.state).toBe('pending')

    // 首次 status 失败（ensure 的 reconcile 被跳过）→ 走 challenge，真实 server 返回 40127 already_registered
    // → adopt 路径再用 status 确认同 kid 并标 active。
    ctx.server.failNext('status', new Error('status endpoint offline'))
    const recovered = await ctx.manager.ensureRegistered(SID)
    expect(recovered).toMatchObject({ kid: pending.kid, reused: true, registered: false })
    expect((await ctx.store.load(SID))!.state).toBe('active')
    expect(ctx.server.server.activeKid).toBe(pending.kid)
    expect(ctx.server.counts.register).toBe(1)
  })

  it('v3R-04: pending + server active 不同 kid → ensure 抛 key-lost（不自动接管、不循环 40127）', async () => {
    const ctx = setup()
    const first = await ctx.manager.ensureRegistered(SID)
    const record = (await ctx.store.load(SID))!
    const other = await ctx.provider.generateKeyPair({ extractablePrivate: false })
    await ctx.store.replace(first.kid, {
      ...record,
      kid: other.kid,
      spki: other.spki,
      fp: other.fp,
      material: other.privateKey,
      state: 'pending',
    })
    const error = await captureError(ctx.manager.ensureRegistered(SID))
    expect(error).toMatchObject({
      code: 'key-lost',
      reason: 'server-active-key-mismatch',
      retryable: false,
      operation: 'ensure',
    })
    expect(await ctx.store.load(SID)).toBeNull()
    expect(ctx.server.server.activeKid).toBe(first.kid)
    expect(ctx.server.counts.register).toBe(1)
  })
})
