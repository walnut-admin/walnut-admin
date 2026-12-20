import { Buffer } from 'node:buffer'
import { AuthRoutes } from '@walnut/contract'
import { parseSignV3Envelope } from '@walnut/sign-sdk/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearAuthSession, getAccessToken, setAuthSession } from '@/api/auth-token'
import {
  createMiniAppSessionKeyController,
  resetMiniAppSessionKeyForTests,
  setMiniAppSessionKeyControllerForTests,
} from '@/api/session-key'
import {
  createFakeSessionKeyServer,
  createMemoryStorage,
  createTestP256Provider,
  TEST_SID,
  verifyV3Headers,
} from '@/api/session-key/__tests__/test-session-key-harness'
import { createMiniAppSessionKeyStore } from '@/api/session-key/session-key-store'
import { createMiniAppSigner } from '../request'

/**
 * miniapp SignerPort 的 v3 切换（真实纯 JS P-256；不 mock 密码学）：
 * - 已登录 + 本地 active key → v3（`X-Sign-Version: 3` / `v3.<kid>.<sig>` / ts+nonce），canonical 与 v2
 *   同一份 wire 输入（query / wireBody / content-type / ticket），真实验签；
 * - 无 key（未 ensure / 40129 回退 v2）→ v2 现状；
 * - 未登录（material=null）/ sign-free 端点 → 空头；
 * - 记录损坏 → 清 key + 清会话 + 40127 错误（重登），不静默换新 key。
 */

const SESSION_KEY = Buffer.alloc(32, 5).toString('base64')
const AES_KEY = Buffer.alloc(32, 7).toString('base64url')
const HKDF_INFO = 'walnut-admin-api-sign-v1'

function accessTokenFor(sid: string, jti = 'j1'): string {
  const payload = Buffer.from(
    JSON.stringify({ userId: 'u1', userName: 'admin', sid, jti, ct: 'miniapp' }),
    'utf8',
  ).toString('base64url')
  return `header.${payload}.signature`
}

function material() {
  return {
    kind: 'miniapp-browser-sign',
    aesKey: AES_KEY,
    hkdfInfo: HKDF_INFO,
    sessionKey: SESSION_KEY,
  }
}

function signerInput(overrides: Record<string, unknown> = {}) {
  return {
    method: 'GET',
    url: '/x',
    path: '/x',
    headers: {},
    material: material(),
    now: 1_800_000_000_000,
    ...overrides,
  }
}

interface Harness {
  controller: ReturnType<typeof createMiniAppSessionKeyController>
  server: ReturnType<typeof createFakeSessionKeyServer>
  storage: ReturnType<typeof createMemoryStorage>
  relogin: { sid: string; reason: string }[]
}

function installHarness(): Harness {
  const provider = createTestP256Provider()
  const storage = createMemoryStorage()
  const store = createMiniAppSessionKeyStore({ provider, storage, prepare: async () => true })
  const server = createFakeSessionKeyServer({ mode: 'prefer' })
  const relogin: { sid: string; reason: string }[] = []
  const controller = createMiniAppSessionKeyController({
    provider,
    store,
    transport: server,
    getSid: () => {
      // 与运行期同一份会话来源。
      const token = getAccessToken()
      if (token === '') return null
      const segment = token.split('.')[1]
      if (segment === undefined) return null
      const payload = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as {
        sid?: string
      }
      return typeof payload.sid === 'string' ? payload.sid : null
    },
    onReloginRequired: ({ sid, reason }) => {
      relogin.push({ sid, reason })
      clearAuthSession()
    },
  })
  setMiniAppSessionKeyControllerForTests(controller)
  return { controller, server, storage, relogin }
}

beforeEach(() => {
  clearAuthSession()
  setAuthSession({
    accessToken: accessTokenFor(TEST_SID),
    sessionKey: SESSION_KEY,
    userName: 'admin',
  })
})

afterEach(() => {
  setMiniAppSessionKeyControllerForTests(null)
  resetMiniAppSessionKeyForTests()
  clearAuthSession()
})

describe('createMiniAppSigner：登录后 v3', () => {
  it('有 active 会话 key → v3 头（ts/nonce/ticket/wireBody/query 与 v2 同一份 wire）真实验签', async () => {
    const { controller } = installHarness()
    const ensured = await controller.ensureAfterLogin()
    if (ensured.status !== 'active') throw new Error('expected active')

    const signer = createMiniAppSigner()
    const now = 1_800_000_000_000
    const headers = (await signer.sign(
      signerInput({
        method: 'POST',
        url: '/x?y=1',
        path: '/x',
        query: 'y=1',
        params: { a: 1, b: 'x y' },
        wireBody: '{"a":1,"b":"x y"}',
        headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'ticket-9' },
        now,
      }) as never,
    )) as Record<string, string>

    expect(headers['X-Sign-Version']).toBe('3')
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
    expect(headers['X-Timestamp']).toBe(String(now))
    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(headers['X-Sign-Ticket']).toBe('ticket-9')
    expect(Object.keys(headers).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Ticket',
      'X-Sign-Version',
      'X-Timestamp',
    ])

    const active = (await controller.manager.getActive(TEST_SID))!
    const checked = await verifyV3Headers({
      headers,
      spki: active.spki,
      sid: TEST_SID,
      method: 'POST',
      path: '/x',
      // 与 v2 同口径：url 自带 query `y=1` + `serializeMiniAppQuery(params)`（`a=1&b=x%20y`）。
      query: 'y=1&a=1&b=x%20y',
      contentType: 'application/json',
      wireBody: '{"a":1,"b":"x y"}',
      ticketId: 'ticket-9',
    })
    expect(checked.ok).toBe(true)
    expect(checked.kid).toBe(ensured.kid)
  })

  it('登录 ensure 在途时首个请求等待登记落定 → v3（不抢跑成 v2）', async () => {
    const { controller } = installHarness()
    // 不 await：模拟 `session:login` 事件已触发权限刷新、而 finishLogin 的 ensure 仍在途。
    const ensuring = controller.ensureAfterLogin()
    const headers = (await createMiniAppSigner().sign(
      signerInput({ method: 'GET', url: '/auth/permissions', path: '/auth/permissions' }) as never,
    )) as Record<string, string>
    expect((await ensuring).status).toBe('active')
    expect(headers['X-Sign-Version']).toBe('3')
    expect(headers['X-Sign']).toMatch(/^v3\.sk1-[\w-]{16}\.[\w-]{86}$/)
  })

  it('refresh 同 sid（换新 AT）→ 不换 key：仍用同一 kid 签 v3，不重新 challenge/register', async () => {
    const { controller, server } = installHarness()
    const ensured = await controller.ensureAfterLogin()
    if (ensured.status !== 'active') throw new Error('expected active')

    // 模拟 refresh：同 sid 的新 AT（jti 不同）写入后，刷新不触发 clearSession → 本地 key 保留。
    setAuthSession({
      accessToken: accessTokenFor(TEST_SID, 'j2-after-refresh'),
      sessionKey: SESSION_KEY,
      userName: 'admin',
    })
    const again = await controller.ensureAfterLogin()
    expect(again).toMatchObject({ status: 'active', kid: ensured.kid, reused: true })
    expect(server.calls.challenge).toBe(1)
    expect(server.calls.register).toBe(1)

    const headers = (await createMiniAppSigner().sign(signerInput() as never)) as Record<
      string,
      string
    >
    const envelope = parseSignV3Envelope(headers['X-Sign'] ?? '')
    expect(headers['X-Sign-Version']).toBe('3')
    expect(envelope?.kid).toBe(ensured.kid)
  })

  it('clearAuthSession（登出）→ 清空会话密钥封存槽（不再可签 v3）', async () => {
    const { controller, storage } = installHarness()
    await controller.ensureAfterLogin()
    expect(storage.map.has('WALNUT_MINI_SESSION_KEY_STORE')).toBe(true)

    clearAuthSession()
    await controller.flushPendingClear()

    expect(await controller.manager.getActiveKid(TEST_SID)).toBeNull()
    expect(storage.map.has('WALNUT_MINI_SESSION_KEY_STORE')).toBe(false)
  })

  it('已登录 GET 无 body：空 body hash；第 2 次签名换新 timestamp + nonce', async () => {
    const { controller } = installHarness()
    await controller.ensureAfterLogin()
    const signer = createMiniAppSigner()
    const first = (await signer.sign(
      signerInput({ method: 'GET', url: '/x', path: '/x', now: 1_800_000_000_000 }) as never,
    )) as Record<string, string>
    const second = (await signer.sign(
      signerInput({ method: 'GET', url: '/x', path: '/x', now: 1_800_000_001_000 }) as never,
    )) as Record<string, string>
    expect(first['X-Nonce']).not.toBe(second['X-Nonce'])
    expect(first['X-Timestamp']).toBe('1800000000000')
    expect(second['X-Timestamp']).toBe('1800000001000')
    expect(first['X-Sign-Ticket']).toBeUndefined()

    const active = (await controller.manager.getActive(TEST_SID))!
    for (const headers of [first, second]) {
      const checked = await verifyV3Headers({
        headers,
        spki: active.spki,
        sid: TEST_SID,
        method: 'GET',
        path: '/x',
        wireBody: null,
      })
      expect(checked.ok).toBe(true)
    }
  })

  it('未登录（material=null）/ sign-free 端点 → 空头，不签', async () => {
    const { controller } = installHarness()
    await controller.ensureAfterLogin()
    const signer = createMiniAppSigner()
    expect(await signer.sign(signerInput({ material: null }) as never)).toEqual({})
    for (const url of [
      AuthRoutes.SESSION_KEY_CHALLENGE,
      AuthRoutes.SESSION_KEY_REGISTER,
      AuthRoutes.SESSION_KEY_STATUS,
      AuthRoutes.REFRESH,
      AuthRoutes.OTP_VERIFY,
    ]) {
      expect(await signer.sign(signerInput({ url }) as never), url).toEqual({})
    }
  })

  it('登录后尚未 ensure（无本地 key）→ 保持 v2 现状（不静默丢签名）', async () => {
    installHarness()
    const signer = createMiniAppSigner()
    const headers = (await signer.sign(signerInput() as never)) as Record<string, string>
    expect(headers['X-Sign-Version']).toBe('2')
    expect(headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
  })

  it('40129 回退 v2 后 → signer 改产 v2（且不再因缺 v3 头被拒）', async () => {
    const { controller, server } = installHarness()
    await controller.ensureAfterLogin()
    server.setMode('off')
    await expect(controller.fallbackToV2()).resolves.toBe(true)
    const headers = (await createMiniAppSigner().sign(signerInput() as never)) as Record<
      string,
      string
    >
    expect(headers['X-Sign-Version']).toBe('2')
    expect(headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
  })

  it('本地记录损坏 → 清 key + 清会话 + 抛 40127（重登），不静默换新 key', async () => {
    const { storage, relogin } = installHarness()
    storage.map.set('WALNUT_MINI_SESSION_KEY_STORE', 'broken-json')
    await expect(createMiniAppSigner().sign(signerInput() as never)).rejects.toMatchObject({
      name: 'MiniAppHttpError',
      code: 40127,
      kind: 'session-key',
      sessionEnded: true,
    })
    expect(relogin).toEqual([{ sid: TEST_SID, reason: 'store-json-invalid' }])
    expect(getAccessToken()).toBe('')
    expect(storage.map.has('WALNUT_MINI_SESSION_KEY_STORE')).toBe(false)
  })
})
