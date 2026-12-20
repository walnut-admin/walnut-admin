import type { SessionKeyTransportPort } from '@walnut/session-key-sdk'
import type { FakeSessionKeyServerOptions } from './test-session-key-harness'
import { parseSignV3Envelope } from '@walnut/sign-sdk/protocol'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/sign-raw'
import { describe, expect, it } from 'vitest'
import { createMiniAppSessionKeyController } from '../session-key-controller'
import { createMiniAppSessionKeyStore } from '../session-key-store'
import {
  createFakeSessionKeyServer,
  createMemoryStorage,
  createTestP256Provider,
  TEST_SID,
  verifyV3Headers,
} from './test-session-key-harness'

/**
 * 会话 P-256 控制器状态机（真 pure-JS P-256 + 真 PoP/ES256 验签的假 server）：
 * 登录 ensure / status 选版 / 40128 重试 / 40127 重登 / 40129 回退 / 40125 heal /
 * v3 头与 canonical（含 sid、query、wireBody、ticket）/ 会话清除 / 缺钥损坏。
 */

function setup(
  options: FakeSessionKeyServerOptions & { transport?: SessionKeyTransportPort } = {},
) {
  const provider = createTestP256Provider()
  const storage = createMemoryStorage()
  const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
  const server = createFakeSessionKeyServer(options)
  const relogin: { sid: string; reason: string }[] = []
  let currentSid: string | null = TEST_SID
  const controller = createMiniAppSessionKeyController({
    provider,
    store,
    transport: options.transport ?? server,
    getSid: () => currentSid,
    onReloginRequired: (input) => {
      relogin.push(input)
    },
  })
  return {
    provider,
    storage,
    store,
    server,
    controller,
    relogin,
    setSid(next: string | null) {
      currentSid = next
    },
  }
}

const NONCE_A = '0123456789abcdef0123456789abcdef'

describe('miniapp 会话密钥控制器：登录 ensure + auto 选版', () => {
  it('prefer（recommended=3）：ensureRegistered → challenge + PoP register（真实验签）→ active；再次 ensure 复用', async () => {
    const { controller, server, store } = setup({ mode: 'prefer' })
    const outcome = await controller.ensureAfterLogin()

    expect(outcome.status).toBe('active')
    if (outcome.status !== 'active') throw new Error('unreachable')
    expect(outcome.registered).toBe(true)
    expect(outcome.reused).toBe(false)
    expect(outcome.kid).toMatch(/^sk1-[\w-]{16}$/)
    expect(server.calls.challenge).toBe(1)
    expect(server.calls.register).toBe(1)
    expect(server.registered()!.kid).toBe(outcome.kid)
    expect(await controller.getActiveKid(TEST_SID)).toBe(outcome.kid)
    expect(controller.resolveSignVersion(TEST_SID)).toBe(3)
    expect(await store.listSids()).toEqual([TEST_SID])

    // 幂等 / 单飞：再次 ensure 复用本地 active 记录（不再 challenge / register）。
    const again = await controller.ensureAfterLogin()
    expect(again).toMatchObject({
      status: 'active',
      kid: outcome.kid,
      reused: true,
      registered: false,
    })
    expect(server.calls.challenge).toBe(1)
    expect(server.calls.register).toBe(1)
  })

  it('并发 ensureAfterLogin 单飞：只登记一次', async () => {
    const { controller, server } = setup({ mode: 'prefer' })
    const [first, second] = await Promise.all([
      controller.ensureAfterLogin(),
      controller.ensureAfterLogin(),
    ])
    expect(first.status).toBe('active')
    expect(second.status).toBe('active')
    expect(server.calls.register).toBe(1)
    expect(server.calls.challenge).toBe(1)
  })

  it('observe / off（recommended=2）：保持 v2，不登记（不发 challenge / register）', async () => {
    for (const mode of ['observe', 'off'] as const) {
      const { controller, server } = setup({ mode })
      const outcome = await controller.ensureAfterLogin()
      expect(outcome).toMatchObject({ status: 'v2' })
      expect(server.calls.challenge).toBe(0)
      expect(server.calls.register).toBe(0)
      expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
      expect(await controller.getActiveKid(TEST_SID)).toBeNull()
    }
  })

  it('required：ensure 登记；失败 → 清本地 + 重登收口（不降级 v2）', async () => {
    const ok = setup({ mode: 'required' })
    expect((await ok.controller.ensureAfterLogin()).status).toBe('active')

    // 前 2 次 register 都 40128 → SDK 已换 challenge 重试一次仍失败 → required 下必须重登。
    const failed = setup({ mode: 'required', registerFailures: 5 })
    const outcome = await failed.controller.ensureAfterLogin()
    expect(outcome.status).toBe('relogin-required')
    expect(failed.server.calls.challenge).toBe(2)
    expect(failed.server.calls.register).toBe(2)
    expect(failed.relogin).toHaveLength(1)
    expect(failed.relogin[0]).toMatchObject({ sid: TEST_SID })
    expect(failed.controller.resolveSignVersion(TEST_SID)).toBeUndefined()
    expect(await failed.store.listSids()).toEqual([])
  })

  it('40128 challenge 重试一次后成功（prefer）', async () => {
    const { controller, server } = setup({ mode: 'prefer', registerFailures: 1 })
    const outcome = await controller.ensureAfterLogin()
    expect(outcome.status).toBe('active')
    expect(server.calls.challenge).toBe(2)
    expect(server.calls.register).toBe(2)
  })

  it('40128 重试耗尽（prefer，非 required）→ 回退 v2，保留 pending（不可签名）', async () => {
    const { controller, server } = setup({ mode: 'prefer', registerFailures: 5 })
    const outcome = await controller.ensureAfterLogin()
    expect(outcome).toMatchObject({ status: 'v2' })
    expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
    expect(await controller.getActiveKid(TEST_SID)).toBeNull()
    expect((await controller.manager.getActive(TEST_SID)) ?? null).toBeNull()
    expect(server.calls.challenge).toBe(2)
  })

  it('40127 非 fresh（register_not_fresh）→ 清本地 key + 重登（即使 prefer）', async () => {
    const { controller, server, store, relogin } = setup({ mode: 'prefer', fresh: false })
    const outcome = await controller.ensureAfterLogin()
    expect(outcome).toMatchObject({ status: 'relogin-required', sid: TEST_SID })
    expect(relogin).toHaveLength(1)
    expect(relogin[0]).toMatchObject({ sid: TEST_SID, reason: 'register_not_fresh' })
    expect(await store.listSids()).toEqual([])
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
    expect(server.calls.register).toBe(1)
  })

  it('40127 rotation_in_progress 不泛化为终态：ensure 不重登/不清 key（V3R-02）', async () => {
    const { controller, store, relogin } = setup({
      mode: 'prefer',
      registerReject: { code: 40127, reason: 'rotation_in_progress' },
    })
    const outcome = await controller.ensureAfterLogin()
    expect(outcome).toMatchObject({ status: 'v2' })
    expect(relogin).toEqual([])
    expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
    expect(await store.listSids()).toEqual([TEST_SID])

    // heal 同样不重登。
    const healSetup = setup({
      mode: 'required',
      registerReject: { code: 40127, reason: 'rotation_in_progress' },
    })
    await expect(healSetup.controller.heal()).rejects.toMatchObject({
      code: 'rotation-in-progress',
    })
    expect(healSetup.relogin).toEqual([])
    expect(healSetup.controller.resolveSignVersion(TEST_SID)).toBe(2)
  })

  it('status 不可用 + challenge 40129（v3 off）→ 回退 v2 并释放（不重登）', async () => {
    const provider = createTestP256Provider()
    const storage = createMemoryStorage()
    const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
    const server = createFakeSessionKeyServer({ mode: 'off' })
    const relogin: unknown[] = []
    const controller = createMiniAppSessionKeyController({
      provider,
      store,
      transport: {
        challenge: (input) => server.challenge(input),
        register: (input) => server.register(input),
        rotate: (input) => server.rotate(input),
        revoke: () => server.revoke(),
        status: async () => {
          throw new Error('status endpoint down')
        },
      },
      getSid: () => TEST_SID,
      onReloginRequired: (input) => {
        relogin.push(input)
      },
    })
    const outcome = await controller.ensureAfterLogin()
    expect(outcome).toMatchObject({ status: 'v2', reason: 'v3_disabled' })
    expect(controller.resolveSignVersion(TEST_SID)).toBe(2)
    expect(relogin).toEqual([])
    expect(server.calls.register).toBe(0)
  })

  it('无会话（getSid → null）→ no-session，不发任何请求', async () => {
    const { controller, server, setSid } = setup({ mode: 'prefer' })
    setSid(null)
    await expect(controller.ensureAfterLogin()).resolves.toEqual({ status: 'no-session' })
    expect(server.calls.status).toBe(0)
  })

  it('本地记录损坏（坏 JSON）→ key-lost → 清槽 + 重登（即使 prefer 也不降级 v2）', async () => {
    const { controller, storage, relogin, setSid, server } = setup({ mode: 'prefer' })
    storage.map.set('WALNUT_MINI_SESSION_KEY_STORE', 'not-json')
    setSid(TEST_SID)
    const outcome = await controller.ensureAfterLogin()
    expect(outcome.status).toBe('relogin-required')
    expect(relogin).toHaveLength(1)
    expect(relogin[0]).toMatchObject({ sid: TEST_SID, reason: 'store-json-invalid' })
    expect(storage.map.has('WALNUT_MINI_SESSION_KEY_STORE')).toBe(false)
    // 仅 status 被调用；没有走到 challenge / register。
    expect(server.calls.register).toBe(0)
  })

  it('40125 heal：无 key 时 ensure → 可签名；失败（非 required）→ 回退 v2 并抛错', async () => {
    const { controller, server } = setup({ mode: 'prefer' })
    await controller.heal()
    expect(controller.resolveSignVersion(TEST_SID)).toBe(3)
    expect(await controller.getActiveKid(TEST_SID)).not.toBeNull()
    expect(server.calls.register).toBe(1)

    const failed = setup({ mode: 'prefer', registerFailures: 5 })
    await expect(failed.controller.heal()).rejects.toMatchObject({ code: 'challenge-rejected' })
    expect(failed.controller.resolveSignVersion(TEST_SID)).toBe(2)
    expect(failed.relogin).toEqual([])

    const requiredFail = setup({ mode: 'required', registerFailures: 5 })
    await expect(requiredFail.controller.heal()).rejects.toMatchObject({
      code: 'challenge-rejected',
    })
    expect(requiredFail.relogin).toHaveLength(1)
    expect(requiredFail.controller.resolveSignVersion(TEST_SID)).toBeUndefined()
  })

  it('40129 fallbackToV2：仅 auto + recommended=2 + 非 required 才切 v2；否则 false', async () => {
    const prefer = setup({ mode: 'prefer' })
    await prefer.controller.ensureAfterLogin()
    await expect(prefer.controller.fallbackToV2()).resolves.toBe(false)
    expect(prefer.controller.resolveSignVersion(TEST_SID)).toBe(3)

    prefer.server.setMode('off')
    await expect(prefer.controller.fallbackToV2()).resolves.toBe(true)
    expect(prefer.controller.resolveSignVersion(TEST_SID)).toBe(2)

    const required = setup({ mode: 'required' })
    await required.controller.ensureAfterLogin()
    required.server.setMode('required')
    await expect(required.controller.fallbackToV2()).resolves.toBe(false)

    const noSid = setup({ mode: 'off' })
    noSid.setSid(null)
    await expect(noSid.controller.fallbackToV2()).resolves.toBe(false)
  })
})

describe('miniapp 会话密钥控制器：v3 请求签名（真 ES256 验签 + server 同源 canonical）', () => {
  it('pOST JSON + query + ticket：头齐全、canonical 含 sid/kid/ticket/wireBody hash，真实验签通过', async () => {
    const { controller } = setup({ mode: 'prefer' })
    const ensured = await controller.ensureAfterLogin()
    if (ensured.status !== 'active') throw new Error('expected active')

    const now = 1_800_000_000_000
    const headers = await controller.signRequest(TEST_SID, {
      method: 'POST',
      path: '/x?y=1',
      query: 'a=1&b=x%20y',
      wireBody: '{"a":1,"b":"中"}',
      headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'ticket-abc' },
      now,
      nonce: NONCE_A,
    })

    expect(headers['X-Sign-Version']).toBe('3')
    expect(headers['X-Timestamp']).toBe(String(now))
    expect(headers['X-Nonce']).toBe(NONCE_A)
    expect(headers['X-Sign-Ticket']).toBe('ticket-abc')
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    const envelope = parseSignV3Envelope(headers['X-Sign']!)
    expect(envelope?.kid).toBe(ensured.kid)

    const checked = await verifyV3Headers({
      headers: headers as unknown as Record<string, string>,
      spki: (await controller.manager.getActive(TEST_SID))!.spki,
      sid: TEST_SID,
      method: 'POST',
      path: '/x',
      query: 'y=1&a=1&b=x%20y',
      contentType: 'application/json',
      wireBody: '{"a":1,"b":"中"}',
      ticketId: 'ticket-abc',
    })
    expect(checked.ok).toBe(true)
    expect(checked.kid).toBe(ensured.kid)
    // canonical：首行 v3、11 字段顺序、sid 为 AT 的 sid、UA 固定 MINIAPP_SIGN_UA。
    expect(checked.raw.startsWith('v3\n')).toBe(true)
    expect(checked.raw).toContain(`\n32:${TEST_SID}\n`)
    expect(checked.raw).toContain(`\n20:${ensured.kid}\n`)
    expect(checked.raw).toContain(`\n${MINIAPP_SIGN_UA.length}:${MINIAPP_SIGN_UA}\n`)
    expect(checked.raw.endsWith('\n')).toBe(true)

    // 篡改 body hash 对应字段 / 换 sid → 验签失败（域绑定）。
    const wrongBody = await verifyV3Headers({
      headers: headers as unknown as Record<string, string>,
      spki: (await controller.manager.getActive(TEST_SID))!.spki,
      sid: TEST_SID,
      method: 'POST',
      path: '/x',
      query: 'y=1&a=1&b=x%20y',
      contentType: 'application/json',
      wireBody: '{"a":1,"b":"tampered"}',
      ticketId: 'ticket-abc',
    })
    expect(wrongBody.ok).toBe(false)
    const wrongSid = await verifyV3Headers({
      headers: headers as unknown as Record<string, string>,
      spki: (await controller.manager.getActive(TEST_SID))!.spki,
      sid: 'b'.repeat(32),
      method: 'POST',
      path: '/x',
      query: 'y=1&a=1&b=x%20y',
      contentType: 'application/json',
      wireBody: '{"a":1,"b":"中"}',
      ticketId: 'ticket-abc',
    })
    expect(wrongSid.ok).toBe(false)
  })

  it('gET 无 body / 无 query：空 body hash；每次签名新 timestamp + nonce', async () => {
    const { controller } = setup({ mode: 'prefer' })
    await controller.ensureAfterLogin()
    const active = (await controller.manager.getActive(TEST_SID))!
    const first = await controller.signRequest(TEST_SID, {
      method: 'GET',
      path: '/system/user/me',
      wireBody: null,
      headers: {},
    })
    const second = await controller.signRequest(TEST_SID, {
      method: 'GET',
      path: '/system/user/me',
      wireBody: null,
      headers: {},
    })
    expect(first['X-Nonce']).not.toBe(second['X-Nonce'])
    expect(first['X-Sign']).not.toBe(second['X-Sign'])
    for (const headers of [first, second]) {
      const checked = await verifyV3Headers({
        headers: headers as unknown as Record<string, string>,
        spki: active.spki,
        sid: TEST_SID,
        method: 'GET',
        path: '/system/user/me',
        wireBody: null,
      })
      expect(checked.ok).toBe(true)
    }
    expect(first['X-Sign-Ticket']).toBeUndefined()
  })
})

describe('miniapp 会话密钥控制器：会话清除 / 换会话', () => {
  it('enqueueSessionCleared(sid) → 清该 sid 本地 key + 版本；其它 sid 不受影响', async () => {
    const shared = setup({ mode: 'prefer' })
    await shared.controller.ensureAfterLogin()

    // 第二个 sid（同 storage / 不同 server），模拟换号后的新会话。
    const sidB = 'b'.repeat(32)
    const provider = createTestP256Provider()
    const serverB = createFakeSessionKeyServer({ mode: 'prefer' }, sidB)
    const controllerB = createMiniAppSessionKeyController({
      provider,
      store: shared.store,
      transport: serverB,
      getSid: () => sidB,
    })
    expect((await controllerB.ensureAfterLogin()).status).toBe('active')
    expect((await shared.store.listSids()).sort()).toEqual([TEST_SID, sidB].sort())

    // 旧会话清除：只删旧 sid，新会话的 key 保留。
    controllerB.enqueueSessionCleared(TEST_SID)
    await controllerB.flushPendingClear()
    expect(await shared.store.listSids()).toEqual([sidB])
    expect(await controllerB.getActiveKid(sidB)).not.toBeNull()

    // 登出（无当前 sid）：clearAll。
    controllerB.enqueueSessionCleared(null)
    await controllerB.flushPendingClear()
    expect(await shared.store.listSids()).toEqual([])
  })

  it('换会话：先入队的旧会话清理在登录 ensure 前完成，不清掉新 key', async () => {
    const shared = setup({ mode: 'prefer' })
    await shared.controller.ensureAfterLogin()

    const sidB = 'b'.repeat(32)
    const serverB = createFakeSessionKeyServer({ mode: 'prefer' }, sidB)
    const controllerB = createMiniAppSessionKeyController({
      provider: createTestP256Provider(),
      store: shared.store,
      transport: serverB,
      getSid: () => sidB,
    })
    controllerB.enqueueSessionCleared(TEST_SID)
    // 不 await 清理，直接进入新登录 ensure：内部先 flushPendingClear。
    const outcome = await controllerB.ensureAfterLogin()
    expect(outcome.status).toBe('active')
    expect(await shared.store.listSids()).toEqual([sidB])
  })

  it('terminateForRelogin：清本地 + 回调重登；同一实例再 ensure 不会拿旧 key 静默签名', async () => {
    const { controller, store, relogin, server } = setup({ mode: 'prefer' })
    await controller.ensureAfterLogin()
    await controller.terminateForRelogin(TEST_SID, 'manual-test')
    expect(relogin).toEqual([{ sid: TEST_SID, reason: 'manual-test' }])
    expect(await store.listSids()).toEqual([])
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
    await expect(
      controller.signRequest(TEST_SID, { method: 'GET', path: '/x', wireBody: null, headers: {} }),
    ).rejects.toMatchObject({ code: 'no-key' })
    // 服务端仍 active：再次 ensure → challenge 40127 already_registered → 重登（不静默换新 key）。
    const outcome = await controller.ensureAfterLogin()
    expect(outcome.status).toBe('relogin-required')
    expect(server.calls.challenge).toBe(2)
  })

  it('显式 revoke（安全事件 / 主动清钥）→ 服务端 revoked + 清本地；之后签名被拒、再 ensure 需重登', async () => {
    const { controller, server, store } = setup({ mode: 'prefer' })
    await controller.ensureAfterLogin()

    const result = await controller.revoke()
    expect(result).toMatchObject({ sid: TEST_SID, revoked: true, localCleared: true })
    expect(server.revokeCalls()).toBe(1)
    expect(await store.listSids()).toEqual([])
    expect(controller.resolveSignVersion(TEST_SID)).toBeUndefined()
    await expect(
      controller.signRequest(TEST_SID, { method: 'GET', path: '/x', wireBody: null, headers: {} }),
    ).rejects.toMatchObject({ code: 'session-revoked' })

    // 服务端已 revoked（status.key.state=revoked）→ 再 ensure：manager tombstone / 40127 → 重登。
    const outcome = await controller.ensureAfterLogin()
    expect(outcome.status).toBe('relogin-required')
  })
})
