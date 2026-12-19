import type { AuthSessionRecord, RefreshLockPort, RefreshSharePort } from './index'
import { describe, expect, it, vi } from 'vitest'
import { createFakePersistence, createFakeSignProvider, deferred, makeJwt } from './__tests__/fakes'
import { createAuthClient, createSignMaterialCoordinator } from './index'

/**
 * Round6 auth 回归：A7 跨实例刷新去重（share 端口）、refresh timeout / abort、
 * signMaterial post-persist 边角、signMaterial 清理失败不阻断 login/clearSession。
 */
const NOW = 1_700_000_000_000
const CLIENT = 'admin-web'

function at(sid = 'sid-1', jti = 'a', overrides: Record<string, unknown> = {}): string {
  return makeJwt({
    ct: CLIENT,
    userName: 'admin',
    realm: 'admin',
    userId: 'u1',
    sid,
    jti,
    exp: Math.floor((NOW + 600_000) / 1000),
    ...overrides,
  })
}

function record(sid = 'sid-1', jti = 'a'): AuthSessionRecord {
  return { accessToken: at(sid, jti), refreshToken: '', sessionKey: 'sk', userName: 'admin' }
}

/** 简单互斥锁：模拟 Web Locks 的跨实例串行（FIFO）。 */
function createSharedLock(): RefreshLockPort {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    runExclusive<T>(task: () => Promise<T>): Promise<T> {
      const run = tail.then(task, task)
      tail = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    },
  }
}

/** 内存共享通道：模拟同源 BroadcastChannel 的刷新结果发布（不落盘）。 */
function createMemoryShare() {
  let latest: AuthSessionRecord | null = null
  let reads = 0
  let publishes = 0
  const share: RefreshSharePort = {
    readLatest() {
      reads += 1
      return latest
    },
    publish(next) {
      publishes += 1
      latest = { ...next }
    },
    clear() {
      latest = null
    },
  }
  return {
    share,
    setLatest(next: AuthSessionRecord | null) {
      latest = next
    },
    get reads() {
      return reads
    },
    get publishes() {
      return publishes
    },
  }
}

describe('a7 · 跨实例刷新去重（lock + refreshShare）', () => {
  it('锁内读到同一会话已刷新结果 → 第二实例直接采用，不二次 issueRefresh', async () => {
    const lock = createSharedLock()
    const shared = createMemoryShare()
    const old = record('sid-1', 'old')
    const persistenceA = createFakePersistence(old)
    const persistenceB = createFakePersistence(old)
    const next = record('sid-1', 'new')
    const calls: string[] = []
    const make = (persistence: ReturnType<typeof createFakePersistence>) =>
      createAuthClient({
        clientType: CLIENT,
        persistence: persistence.port,
        refreshTransport: {
          async issueRefresh() {
            calls.push('issue')
            return { accessToken: next.accessToken }
          },
        },
        clock: { now: () => NOW },
        lock,
        refreshShare: shared.share,
        policy: { allowedClientTypes: ['admin-desktop'] },
      })
    const clientA = make(persistenceA)
    const clientB = make(persistenceB)
    const eventsB: string[] = []
    clientB.subscribe((event) => eventsB.push(event.type))

    const first = clientA.refresh({ requireRefreshToken: false })
    const second = clientB.refresh({ requireRefreshToken: false })
    await Promise.all([first, second])

    expect(calls).toHaveLength(1)
    expect(persistenceA.record?.accessToken).toBe(next.accessToken)
    expect(persistenceB.record?.accessToken).toBe(next.accessToken)
    expect(clientB.getAccessToken()).toBe(next.accessToken)
    expect(clientB.getSnapshot().version).toBe(1)
    expect(eventsB).toContain('session:refreshed')
    expect(shared.publishes).toBe(1)
  })

  it('共享结果是不同会话（sid 不同）→ 不采用，仍走自己的 refresh', async () => {
    const lock = createSharedLock()
    const shared = createMemoryShare()
    const old = record('sid-1', 'old')
    shared.setLatest(record('sid-other', 'new'))
    const persistence = createFakePersistence(old)
    let calls = 0
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: {
        async issueRefresh() {
          calls += 1
          return { accessToken: record('sid-1', 'self-new').accessToken }
        },
      },
      clock: { now: () => NOW },
      lock,
      refreshShare: shared.share,
    })
    await client.refresh({ requireRefreshToken: false })
    expect(calls).toBe(1)
    expect(persistence.record?.accessToken).toBe(record('sid-1', 'self-new').accessToken)
  })

  it('未注入 refreshShare（native 单实例）→ 无共享读取，照常一次 issue', async () => {
    const old = record('sid-1', 'old')
    const persistence = createFakePersistence(old)
    let calls = 0
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: {
        async issueRefresh() {
          calls += 1
          return { accessToken: record('sid-1', 'next').accessToken }
        },
      },
      clock: { now: () => NOW },
      lock: createSharedLock(),
    })
    await client.refresh({ requireRefreshToken: false })
    expect(calls).toBe(1)
  })
})

describe('refresh timeout / abort', () => {
  it('timeoutMs：transport 永挂起也会拒绝（TimeoutError）并释放单飞，下一次可重试', async () => {
    const old = record('sid-1', 'old')
    const persistence = createFakePersistence(old)
    let calls = 0
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: {
        async issueRefresh(_input) {
          calls += 1
          if (calls === 1) return new Promise(() => undefined)
          return { accessToken: record('sid-1', 'next').accessToken }
        },
      },
      clock: { now: () => NOW },
    })

    await expect(
      client.refresh({ timeoutMs: 25, requireRefreshToken: false }),
    ).rejects.toMatchObject({
      name: 'TimeoutError',
      code: 'ETIMEDOUT',
    })
    expect(persistence.record?.accessToken).toBe(old.accessToken)
    // 单飞已释放：下一次 refresh 正常发出。
    await expect(
      client.refresh({ timeoutMs: 100, requireRefreshToken: false }),
    ).resolves.toMatchObject({
      version: 1,
    })
    expect(calls).toBe(2)
  })

  it('外部 AbortSignal 取消 → 以 AbortError 拒绝，单飞释放', async () => {
    const old = record('sid-1', 'old')
    const persistence = createFakePersistence(old)
    const controller = new AbortController()
    let calls = 0
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: {
        async issueRefresh(input) {
          calls += 1
          if (calls === 1) {
            input.signal?.addEventListener('abort', () => undefined, { once: true })
            return new Promise(() => undefined)
          }
          return { accessToken: record('sid-1', 'next').accessToken }
        },
      },
      clock: { now: () => NOW },
    })

    const pending = client.refresh({ signal: controller.signal, requireRefreshToken: false })
    await Promise.resolve()
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await expect(client.refresh({ requireRefreshToken: false })).resolves.toMatchObject({
      version: 1,
    })
    expect(calls).toBe(2)
  })

  it('正常完成会清掉 timeout 计时器（不向后续调用泄漏 abort）', async () => {
    const old = record('sid-1', 'old')
    const persistence = createFakePersistence(old)
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: {
        async issueRefresh() {
          return { accessToken: record('sid-1', 'next').accessToken }
        },
      },
      clock: { now: () => NOW },
    })
    await expect(
      client.refresh({ timeoutMs: 30, requireRefreshToken: false }),
    ).resolves.toMatchObject({
      version: 1,
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(client.getAccessToken()).toBe(record('sid-1', 'next').accessToken)
  })
})

describe('signMaterial post-persist 边角 / clear 失败不阻断清态', () => {
  it('旧 flight 的 persist 挂起期间 invalidate + 新 ensure：旧 persist 完成后不得抹掉新材料', async () => {
    const persistEntered = deferred<void>()
    const releaseOldPersist = deferred<void>()
    let persistCalls = 0
    const sign = createFakeSignProvider({
      async persist() {
        persistCalls += 1
        if (persistCalls === 1) {
          persistEntered.resolve()
          await releaseOldPersist.promise
        }
      },
    })
    const coordinator = createSignMaterialCoordinator({
      provider: sign.provider,
      clock: { now: () => NOW },
    })

    const oldFlight = coordinator.ensure()
    await persistEntered.promise
    // 旧 flight persist 挂起期间：invalidate + force 新签发。
    const invalidated = coordinator.invalidate()
    const newFlight = coordinator.ensure({ force: true })
    releaseOldPersist.resolve()
    await invalidated
    const [oldResult, newResult] = await Promise.allSettled([oldFlight, newFlight])

    // 旧等待者跟随新 flight（或作废）；关键是新落盘材料必须还在。
    expect(newResult.status).toBe('fulfilled')
    if (newResult.status === 'fulfilled') {
      expect(newResult.value.signKey).toBe('key-2')
    }
    expect(oldResult.status).toBe('fulfilled')
    expect(sign.material?.signKey).toBe('key-2')
    expect(coordinator.read()?.signKey).toBe('key-2')
  })

  it('clearSession 时 signMaterial.clear 失败不阻断本地会话清理（best-effort）', async () => {
    const old = record('sid-1', 'old')
    const persistence = createFakePersistence(old)
    const sign = createFakeSignProvider({
      initial: { signKey: 'k', signKeyId: 'kid', expiresAt: NOW + 60_000 },
      clear: async () => {
        throw new Error('sign clear failed')
      },
    })
    const events: string[] = []
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: {
        async issueRefresh() {
          return { accessToken: record('sid-1', 'next').accessToken }
        },
      },
      signMaterial: sign.provider,
      clock: { now: () => NOW },
      onEvent: (event) => events.push(event.type),
    })

    await expect(client.clearSession('logout')).resolves.toBeUndefined()
    expect(persistence.record).toBeNull()
    expect(client.getSnapshot().status).toBe('anonymous')
    expect(events).toContain('session:cleared')
  })

  it('login 时 signMaterial.clear 失败不阻断登录提交', async () => {
    const persistence = createFakePersistence(null)
    const sign = createFakeSignProvider({
      clear: async () => {
        throw new Error('sign clear failed')
      },
    })
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: { issueRefresh: vi.fn() as never },
      signMaterial: sign.provider,
      clock: { now: () => NOW },
    })
    const token = record('sid-1', 'login').accessToken
    await expect(
      client.commitAuthResponse({ accessToken: token, sessionKey: 'sk' }, { mode: 'login' }),
    ).resolves.toMatchObject({ status: 'authenticated', version: 1 })
    expect(persistence.record?.accessToken).toBe(token)
  })

  it('显式 invalidateSignMaterial 仍传播 clear 失败（与 best-effort 主流程区分）', async () => {
    const persistence = createFakePersistence(null)
    const sign = createFakeSignProvider({
      initial: { signKey: 'k', signKeyId: 'kid', expiresAt: NOW + 60_000 },
      clear: async () => {
        throw new Error('sign clear failed')
      },
    })
    const client = createAuthClient({
      clientType: CLIENT,
      persistence: persistence.port,
      refreshTransport: { issueRefresh: vi.fn() as never },
      signMaterial: sign.provider,
      clock: { now: () => NOW },
    })
    await expect(client.invalidateSignMaterial()).rejects.toThrow('sign clear failed')
  })
})
