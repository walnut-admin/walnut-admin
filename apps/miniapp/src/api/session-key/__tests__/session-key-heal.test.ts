import { randomBytes } from 'node:crypto'
import { createMemorySessionKeyStore } from '@walnut/session-key-sdk'
import { describe, expect, it } from 'vitest'
import { createMiniAppSessionKeyController } from '../session-key-controller'
import {
  createFakeSessionKeyServer,
  createTestP256Provider,
  TEST_SID,
} from './test-session-key-harness'

/**
 * F-V3-1：40125 heal 先 `reconcile` 对齐 server/local（真实 pure-JS P-256 + 真实验签 PoP 的假
 * server + 真实 SDK manager；只 mock 传输 / 状态）：
 * - 本地 active + 服务端 sessionKeys 丢失 + fresh allowed → reconcile 清本地 → 重新 challenge+register；
 * - server none + 不允许（非 fresh）→ 清本地 + 重登，不重新登记；
 * - 本地无记录 → 正常登记；
 * - 正常 active 同 kid → 幂等复用（不重复 challenge/register）；
 * - 40127 终态（register 被拒 / revoked）→ 清本地 + 重登；
 * - MFA pending：ensureAfterLogin 仍 skipped（不登记、不清会话）。
 */

type FakeServerOptions = NonNullable<Parameters<typeof createFakeSessionKeyServer>[0]>

function setup(options: FakeServerOptions = {}) {
  const server = createFakeSessionKeyServer(options)
  const store = createMemorySessionKeyStore()
  const relogin: Array<{ sid: string; reason: string }> = []
  const controller = createMiniAppSessionKeyController({
    provider: createTestP256Provider(),
    store,
    transport: server,
    getSid: () => TEST_SID,
    now: () => 1_800_000_000_000,
    randomBytes: (length: number) => new Uint8Array(randomBytes(length)),
    onReloginRequired: (input) => {
      relogin.push(input)
    },
  })
  return { server, store, controller, relogin }
}

async function registerInitial(): Promise<{
  server: ReturnType<typeof createFakeSessionKeyServer>
  store: ReturnType<typeof createMemorySessionKeyStore>
  controller: ReturnType<typeof createMiniAppSessionKeyController>
  relogin: Array<{ sid: string; reason: string }>
  kid: string
}> {
  const env = setup()
  const ensured = await env.controller.ensureAfterLogin()
  if (ensured.status !== 'active') throw new Error(`expected active, got ${ensured.status}`)
  return { ...env, kid: ensured.kid }
}

function snapshotCalls(server: ReturnType<typeof createFakeSessionKeyServer>) {
  return { ...server.calls }
}

describe('miniapp F-V3-1 · 40125 heal：reconcile → ensureRegistered（真实 P-256 + 真实验签）', () => {
  it('本地 active + 服务端 key 丢失（fresh allowed）→ reconcile 清旧记录 → 重新 challenge/register → 新 kid 生效', async () => {
    const env = await registerInitial()
    const before = snapshotCalls(env.server)
    expect(env.server.registered()?.kid).toBe(env.kid)

    env.server.dropActive() // 服务端 sessionKeys 丢失（本地仍 active k1）
    await expect(env.controller.heal()).resolves.toBeUndefined()

    const healed = await env.store.load(TEST_SID)
    expect(healed?.state).toBe('active')
    expect(healed?.kid).not.toBe(env.kid)
    expect(env.server.registered()?.kid).toBe(healed?.kid)
    expect(env.server.calls.status).toBe(before.status + 1)
    expect(env.server.calls.challenge).toBe(before.challenge + 1)
    expect(env.server.calls.register).toBe(before.register + 1)
    expect(env.relogin).toEqual([])
  })

  it('server none + registration 不允许（非 fresh）→ 清本地 key + 重登，不重新登记', async () => {
    const env = await registerInitial()
    env.server.setFresh(false)
    env.server.dropActive()
    const before = snapshotCalls(env.server)

    await expect(env.controller.heal()).rejects.toMatchObject({
      code: 'key-lost',
      reason: 'server-key-diverged',
      retryable: false,
    })
    expect(await env.store.load(TEST_SID)).toBeNull()
    expect(env.relogin).toEqual([{ sid: TEST_SID, reason: 'server-key-diverged' }])
    expect(env.server.calls.challenge).toBe(before.challenge)
    expect(env.server.calls.register).toBe(before.register)
  })

  it('本地无记录 → heal 正常登记（challenge + 真实验签 PoP register）', async () => {
    const env = setup()

    await expect(env.controller.heal()).resolves.toBeUndefined()

    const record = await env.store.load(TEST_SID)
    expect(record?.state).toBe('active')
    expect(env.server.registered()?.kid).toBe(record?.kid)
    expect(env.server.calls.status).toBe(1)
    expect(env.server.calls.challenge).toBe(1)
    expect(env.server.calls.register).toBe(1)
    expect(env.relogin).toEqual([])
  })

  it('正常 server active 同 kid → reconcile 不改本地，ensureRegistered 幂等复用（不再 challenge/register）', async () => {
    const env = await registerInitial()
    const before = snapshotCalls(env.server)

    await expect(env.controller.heal()).resolves.toBeUndefined()

    expect(env.server.calls.status).toBe(before.status + 1)
    expect(env.server.calls.challenge).toBe(before.challenge)
    expect(env.server.calls.register).toBe(before.register)
    expect((await env.store.load(TEST_SID))?.kid).toBe(env.kid)
    expect(env.relogin).toEqual([])
  })

  it('40127 register 拒绝（终态）→ 清本地 key + 重登，不退还为 skipped', async () => {
    const env = await registerInitial()
    env.server.dropActive()
    env.server.setRegisterReject({ code: 40127, reason: 'register_not_fresh' })
    const before = snapshotCalls(env.server)

    await expect(env.controller.heal()).rejects.toMatchObject({
      code: 'register-rejected',
      reason: 'relogin-required',
    })
    expect(await env.store.load(TEST_SID)).toBeNull()
    expect(env.relogin).toHaveLength(1)
    expect(env.relogin[0]).toMatchObject({ sid: TEST_SID })
    expect(env.server.calls.challenge).toBe(before.challenge + 1)
    expect(env.server.calls.register).toBe(before.register + 1)
  })

  it('server revoked → reconcile needsRelogin → 清本地 + session-revoked 终态（不重新登记）', async () => {
    const env = await registerInitial()
    await env.server.revoke()
    const before = snapshotCalls(env.server)

    await expect(env.controller.heal()).rejects.toMatchObject({
      code: 'session-revoked',
      reason: 'key_state_revoked',
      retryable: false,
    })
    expect(await env.store.load(TEST_SID)).toBeNull()
    expect(env.relogin).toHaveLength(1)
    expect(env.server.calls.challenge).toBe(before.challenge)
    expect(env.server.calls.register).toBe(before.register)
  })

  it('mfa pending 不回归：ensureAfterLogin 仍 skipped（不登记 / 不重登 / 本地无记录）', async () => {
    const env = setup({ mfaPending: true })

    const outcome = await env.controller.ensureAfterLogin()

    expect(outcome).toMatchObject({ status: 'skipped', sid: TEST_SID, reason: 'mfa_pending' })
    expect(env.server.calls.challenge).toBe(0)
    expect(env.server.calls.register).toBe(0)
    expect(env.relogin).toEqual([])
    expect(await env.store.load(TEST_SID)).toBeNull()
  })
})
