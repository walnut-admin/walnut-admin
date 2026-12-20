import type { SessionPort, SessionSnapshot } from './types'
import { describe, expect, it, vi } from 'vitest'
import { createSessionEndCoordinator } from './end-session'

function createFakeSession(options: { token?: string; version?: number } = {}) {
  let token = options.token ?? 'AT1'
  let version = options.version ?? 1
  let cleared = 0
  let clears = 0
  const session: SessionPort = {
    getSnapshot(): SessionSnapshot {
      return {
        status: token === '' ? 'anonymous' : 'authenticated',
        version,
        session:
          token === ''
            ? null
            : {
                userName: 'u',
                userId: '1',
                realm: null,
                clientType: 'admin-web',
                sid: null,
                mfaVerified: true,
              },
      }
    },
    getCredentials: () => ({ accessToken: token, refreshToken: '', deviceId: null, version }),
    refresh: async () => undefined,
    ensureSignMaterial: async () => null,
    invalidateSignMaterial: async () => undefined,
    async clearSession() {
      clears += 1
      await Promise.resolve()
      token = ''
      version += 1
      cleared += 1
    },
  }
  return {
    session,
    setSession(nextToken: string, nextVersion: number) {
      token = nextToken
      version = nextVersion
    },
    get clears() {
      return clears
    },
    get cleared() {
      return cleared
    },
    get token() {
      return token
    },
  }
}

describe('单飞 endSession（per-client 协调器）', () => {
  it('并发 40102/40121/40109 → revoke once、clear once、onSessionExpired once', async () => {
    const fake = createFakeSession()
    let releaseRevoke!: () => void
    const revoke = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseRevoke = resolve
      })
    })
    const onSessionExpired = vi.fn()
    const telemetry = vi.fn()
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      revoke,
      onSessionExpired,
      telemetry,
    })

    const ends = Promise.all([
      // 第一个到达的是 40121（revoke=true）：整条单飞以它的 reason / revoke 为准；
      // 其余并发（40102 / 40109）复用同一个 promise，不各自撤一次 / 清一次 / 回调一次。
      coordinator.end({ reason: 'client-mismatch', revoke: true, code: 40121 }),
      coordinator.end({ reason: 'refresh-expired', revoke: false, code: 40102 }),
      coordinator.end({ reason: 'duplicate-auth', revoke: true, code: 40109 }),
    ])
    // 等第一个 revoke 挂起（同一会话的其它调用共享同一个 promise）
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(coordinator.isEnding()).toBe(true)
    releaseRevoke()
    const results = await ends

    expect(results.every((r) => r.ended)).toBe(true)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ code: 40121 }))
    expect(fake.clears).toBe(1)
    expect(fake.cleared).toBe(1)
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
    expect(onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'client-mismatch', code: 40121 }),
    )
    expect(coordinator.isEnding()).toBe(false)
    expect(telemetry).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session', phase: 'ended' }),
    )
  })

  it('revoke 失败仍 clear + onSessionExpired（best-effort 撤 RT，不阻断本地登出）', async () => {
    const fake = createFakeSession()
    const revoke = vi.fn(async () => {
      throw new Error('offline')
    })
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      revoke,
      onSessionExpired,
    })

    await expect(
      coordinator.end({ reason: 'client-mismatch', revoke: true, code: 40121 }),
    ).resolves.toEqual({ ended: true })
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(fake.clears).toBe(1)
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('clearSession 抛错仍回调 onSessionExpired（不向调用方抛）', async () => {
    const fake = createFakeSession()
    fake.session.clearSession = vi.fn(async () => {
      throw new Error('storage failed')
    })
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({ session: fake.session, onSessionExpired })

    await expect(
      coordinator.end({ reason: 'rt-reuse', revoke: false, code: 40124 }),
    ).resolves.toEqual({ ended: true })
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('onSessionExpired 抛错不影响 ended 结论', async () => {
    const fake = createFakeSession()
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      onSessionExpired: vi.fn(async () => {
        throw new Error('router failed')
      }),
    })
    await expect(
      coordinator.end({ reason: 'duplicate-auth', revoke: true, code: 40109 }),
    ).resolves.toEqual({ ended: true })
    expect(fake.clears).toBe(1)
  })

  it('stale → 不做任何副作用（不 revoke / 不 clear / 不回调）', async () => {
    const fake = createFakeSession()
    const revoke = vi.fn()
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      revoke,
      onSessionExpired,
    })

    await expect(
      coordinator.end({ reason: 'refresh-expired', revoke: true, stale: true, code: 40102 }),
    ).resolves.toEqual({
      ended: false,
      skipped: 'stale',
    })
    expect(revoke).not.toHaveBeenCalled()
    expect(fake.clears).toBe(0)
    expect(onSessionExpired).not.toHaveBeenCalled()
  })

  it('revoke=false 时不调 revoke（40102/40123/40124）', async () => {
    const fake = createFakeSession()
    const revoke = vi.fn()
    const coordinator = createSessionEndCoordinator({ session: fake.session, revoke })
    await coordinator.end({ reason: 'refresh-expired', revoke: false, code: 40102 })
    expect(revoke).not.toHaveBeenCalled()
    expect(fake.clears).toBe(1)
  })

  it('没有 SessionPort（匿名客户端）→ disabled，不回调', async () => {
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({ onSessionExpired })
    await expect(coordinator.end({ reason: 'unauthenticated', revoke: true })).resolves.toEqual({
      ended: false,
      skipped: 'disabled',
    })
    expect(onSessionExpired).not.toHaveBeenCalled()
  })

  it('新会话出现后允许下一次 endSession（不永久锁死）', async () => {
    const fake = createFakeSession({ token: 'AT1', version: 1 })
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({ session: fake.session, onSessionExpired })

    await coordinator.end({ reason: 'refresh-expired', revoke: false })
    expect(onSessionExpired).toHaveBeenCalledTimes(1)

    fake.setSession('AT2', 5)
    await coordinator.end({ reason: 'refresh-expired', revoke: false })
    expect(onSessionExpired).toHaveBeenCalledTimes(2)
    expect(fake.clears).toBe(2)
  })

  it('单飞期间新会话出现（identity 变了）→ 新 endSession 独立执行，不被旧 in-flight 吞掉', async () => {
    const fake = createFakeSession({ token: 'AT1', version: 1 })
    let releaseFirst!: () => void
    const revokedTokens: string[] = []
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      revoke: async () => {
        revokedTokens.push(fake.session.getCredentials().accessToken)
        if (revokedTokens.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
        }
      },
      onSessionExpired: vi.fn(),
    })

    const first = coordinator.end({ reason: 'client-mismatch', revoke: true })
    await vi.waitFor(() => expect(revokedTokens.length).toBe(1))
    fake.setSession('AT2', 9)
    const second = coordinator.end({ reason: 'duplicate-auth', revoke: true })
    await vi.waitFor(() => expect(revokedTokens.length).toBe(2))
    releaseFirst()
    await Promise.all([first, second])
    expect(fake.clears).toBeGreaterThanOrEqual(1)
  })

  it('revoke 期间出现新登录 → 旧 endSession 返回 stale，绝不清掉新会话 / 不回调', async () => {
    const fake = createFakeSession({ token: 'AT1', version: 1 })
    let revokeEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      revokeEntered = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const revoke = vi.fn(async () => {
      revokeEntered()
      await gate
    })
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      revoke,
      onSessionExpired,
    })

    const ending = coordinator.end({ reason: 'duplicate-auth', revoke: true, code: 40109 })
    await entered
    // 用户重新登录成功（新 AT / version 9），旧的 revoke 仍在途。
    fake.setSession('AT2', 9)
    release()
    await expect(ending).resolves.toEqual({ ended: false, skipped: 'stale' })

    expect(fake.token).toBe('AT2')
    expect(fake.clears).toBe(0)
    expect(fake.cleared).toBe(0)
    expect(onSessionExpired).not.toHaveBeenCalled()
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('meta 原样透传给 onSessionExpired（40102 revokeReason），无 meta 时不添字段', async () => {
    const fake = createFakeSession()
    const onSessionExpired = vi.fn()
    const coordinator = createSessionEndCoordinator({
      session: fake.session,
      onSessionExpired,
    })
    const meta = { revokeReason: 'forceQuitOnline', retryAfterSec: 12 }

    await coordinator.end({
      reason: 'refresh-expired',
      revoke: false,
      code: 40102,
      meta,
    })
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
    expect(onSessionExpired).toHaveBeenCalledWith({
      reason: 'refresh-expired',
      code: 40102,
      meta,
    })

    const second = createFakeSession()
    const onSecond = vi.fn()
    const secondCoordinator = createSessionEndCoordinator({
      session: second.session,
      onSessionExpired: onSecond,
    })
    await secondCoordinator.end({ reason: 'duplicate-auth', revoke: true, code: 40109 })
    expect(onSecond).toHaveBeenCalledWith({ reason: 'duplicate-auth', code: 40109 })
    const secondPayload = onSecond.mock.calls[0]?.[0] as Record<string, unknown> | undefined
    expect(secondPayload).toBeDefined()
    expect(secondPayload !== undefined && 'meta' in secondPayload).toBe(false)
  })
})
