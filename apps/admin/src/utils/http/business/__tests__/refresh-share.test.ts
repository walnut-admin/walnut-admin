import type { AuthSessionRecord, RefreshLockPort } from '@walnut/auth-sdk'
import type { RefreshShareChannel } from '../refresh-share'
import { createAuthClient } from '@walnut/auth-sdk'
import { describe, expect, it } from 'vitest'
import { createAdminRefreshShare } from '../refresh-share'

/**
 * A7 跨实例刷新去重：`refresh-share` 同源通道 + auth-sdk lock/share 端口。
 * 用内存 channel hub 模拟两个标签页（同源 BroadcastChannel 语义：不投递给自己）。
 */

const NOW = 1_700_000_000_000
const CLIENT = 'admin-web'

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string => {
    const bytes = new TextEncoder().encode(JSON.stringify(value))
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`
}

function at(sid: string, jti: string): string {
  return makeJwt({
    ct: CLIENT,
    userName: 'admin',
    realm: 'admin',
    userId: 'u1',
    sid,
    jti,
    exp: Math.floor((NOW + 600_000) / 1000),
  })
}

function record(sid: string, jti: string): AuthSessionRecord {
  return { accessToken: at(sid, jti), refreshToken: '', sessionKey: 'sk', userName: 'admin' }
}

function createChannelHub() {
  const registry = new Map<
    string,
    Set<RefreshShareChannel & { listeners: Set<(event: { data: unknown }) => void> }>
  >()
  const factory = (name: string): RefreshShareChannel => {
    const listeners = new Set<(event: { data: unknown }) => void>()
    const channel: RefreshShareChannel & {
      listeners: Set<(event: { data: unknown }) => void>
    } = {
      listeners,
      postMessage(message) {
        for (const peer of registry.get(name) ?? []) {
          if (peer === channel) continue
          for (const listener of [...peer.listeners]) {
            queueMicrotask(() => listener({ data: JSON.parse(JSON.stringify(message)) as unknown }))
          }
        }
      },
      addEventListener(_type, listener) {
        listeners.add(listener)
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener)
      },
      close() {
        registry.get(name)?.delete(channel)
        listeners.clear()
      },
    }
    const bucket = registry.get(name) ?? new Set()
    bucket.add(channel)
    registry.set(name, bucket)
    return channel
  }
  /** 绕过类型守卫直接向通道广播（模拟恶意 / 旧版本标签页的畸形消息）。 */
  const rawPost = (name: string, message: unknown): void => {
    for (const peer of registry.get(name) ?? []) {
      for (const listener of [...peer.listeners]) {
        queueMicrotask(() => listener({ data: JSON.parse(JSON.stringify(message)) as unknown }))
      }
    }
  }
  return { factory, rawPost }
}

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

function createMemoryPersistence(initial: AuthSessionRecord) {
  let record: AuthSessionRecord | null = { ...initial }
  return {
    port: {
      readSession: () => (record === null ? null : { ...record }),
      writeSession: (next: AuthSessionRecord) => {
        record = { ...next }
      },
      clearSession: () => {
        record = null
      },
    },
    get record() {
      return record
    },
  }
}

describe('createAdminRefreshShare（同源 BroadcastChannel 适配）', () => {
  it('publish 后其它标签页 readLatest 得到同一记录；clear 后清空', async () => {
    const hub = createChannelHub()
    const tabA = createAdminRefreshShare({ channelFactory: hub.factory })
    const tabB = createAdminRefreshShare({
      channelFactory: hub.factory,
      queryTimeoutMs: 10,
    })
    const next = record('sid-1', 'new')

    tabA.publish(next)
    await Promise.resolve()
    await expect(tabB.readLatest()).resolves.toEqual(next)

    tabA.clear()
    await Promise.resolve()
    await expect(tabB.readLatest()).resolves.toBeNull()

    tabA.dispose()
    tabB.dispose()
  })

  it('发布早于第二标签页订阅时，readLatest 通过 query/reply 取回', async () => {
    const hub = createChannelHub()
    const tabA = createAdminRefreshShare({ channelFactory: hub.factory })
    const next = record('sid-1', 'published-before-b')
    tabA.publish(next)
    await Promise.resolve()

    const tabB = createAdminRefreshShare({
      channelFactory: hub.factory,
      queryTimeoutMs: 50,
    })
    await expect(tabB.readLatest()).resolves.toEqual(next)
    tabA.dispose()
    tabB.dispose()
  })

  it('畸形消息被忽略（不接收非会话记录对象）', async () => {
    const hub = createChannelHub()
    const tabA = createAdminRefreshShare({ channelFactory: hub.factory })
    const tabB = createAdminRefreshShare({
      channelFactory: hub.factory,
      queryTimeoutMs: 10,
    })
    // 直接向通道投递畸形 committed / reply（模拟恶意 / 旧版本标签页）。
    hub.rawPost('walnut-admin:refresh-share', {
      type: 'refresh-share:committed',
      record: { bad: true },
    })
    hub.rawPost('walnut-admin:refresh-share', {
      type: 'refresh-share:reply',
      requestId: 'nope',
      record: { accessToken: 123 },
    })
    await Promise.resolve()
    await expect(tabB.readLatest()).resolves.toBeNull()
    tabA.dispose()
    tabB.dispose()
  })
})

describe('a7 · 两标签页共享 Web Lock + refreshShare：只发一次 /auth/refresh', () => {
  it('第二标签页在锁内采用第一标签页刚刷新的 AT，不再二次刷新', async () => {
    const hub = createChannelHub()
    const lock = createSharedLock()
    const old = record('sid-1', 'old')
    const next = record('sid-1', 'new')
    const persistenceA = createMemoryPersistence(old)
    const persistenceB = createMemoryPersistence(old)
    let refreshCalls = 0

    const makeTab = (persistence: ReturnType<typeof createMemoryPersistence>) =>
      createAuthClient({
        clientType: CLIENT,
        persistence: persistence.port,
        refreshTransport: {
          async issueRefresh() {
            refreshCalls += 1
            return { accessToken: next.accessToken }
          },
        },
        clock: { now: () => NOW },
        lock,
        refreshShare: createAdminRefreshShare({ channelFactory: hub.factory }),
        policy: { allowedClientTypes: ['admin-desktop'] },
      })

    const tabA = makeTab(persistenceA)
    const tabB = makeTab(persistenceB)
    const eventsB: string[] = []
    tabB.subscribe((event) => eventsB.push(event.type))

    const a = tabA.refresh({ requireRefreshToken: false })
    const b = tabB.refresh({ requireRefreshToken: false })
    await Promise.all([a, b])

    expect(refreshCalls).toBe(1)
    expect(persistenceA.record?.accessToken).toBe(next.accessToken)
    expect(persistenceB.record?.accessToken).toBe(next.accessToken)
    expect(tabB.getSnapshot().version).toBe(1)
    expect(eventsB).toContain('session:refreshed')
  })

  it('不同会话（sid 不同）的共享结果不会被采用：第二标签页仍刷新自己的会话', async () => {
    const hub = createChannelHub()
    const lock = createSharedLock()
    const old = record('sid-1', 'old')
    const persistenceA = createMemoryPersistence(record('sid-other', 'old-other'))
    const persistenceB = createMemoryPersistence(old)
    const refreshCalls: string[] = []

    const makeTab = (persistence: ReturnType<typeof createMemoryPersistence>, token: string) =>
      createAuthClient({
        clientType: CLIENT,
        persistence: persistence.port,
        refreshTransport: {
          async issueRefresh() {
            refreshCalls.push(token)
            return { accessToken: token }
          },
        },
        clock: { now: () => NOW },
        lock,
        refreshShare: createAdminRefreshShare({ channelFactory: hub.factory }),
      })

    const tabA = makeTab(persistenceA, at('sid-other', 'new-other'))
    const tabB = makeTab(persistenceB, at('sid-1', 'new-self'))
    await Promise.all([
      tabA.refresh({ requireRefreshToken: false }),
      tabB.refresh({ requireRefreshToken: false }),
    ])

    expect(refreshCalls).toHaveLength(2)
    expect(persistenceB.record?.accessToken).toBe(at('sid-1', 'new-self'))
  })
})
