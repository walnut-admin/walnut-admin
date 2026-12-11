import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheAuthzService } from '../authz.cache'

/**
 * P0-2 / P0-6：授权版本与实时快照的缓存层契约。
 *
 * 判据：
 * - 版本比较把缺失 `av` 当 0（滚动发布窗口兼容），落后即 false；
 * - bump = INCR + 删 live 快照（两者必须成对，否则 guard 会读到旧 membership）；
 * - 快照 TTL = AT 有效期（不是 RT）；
 * - 命中/失败计数可读（日志型指标的最小实现）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const AT_TTL = 900

function makeService(initialVersion = 0) {
  let version = initialVersion
  const store = new Map<string, unknown>()

  const getNumber = vi.fn(async (key: string) => {
    if (key.includes('AUTH:USER:VERSION') && version !== 0) return version
    return 0
  })
  const incr = vi.fn(async () => {
    version += 1
    return version
  })
  const del = vi.fn(async (key: string) => {
    const existed = store.has(key)
    store.delete(key)
    return existed ? true : null
  })
  const set = vi.fn(async (key: string, value: unknown, options: { ttl: number }) => {
    store.set(key, { value, ttl: options.ttl })
  })
  const get = vi.fn(async (key: string) => {
    const entry = store.get(key) as { value: unknown } | undefined
    return entry === undefined ? null : entry.value
  })
  const delByPattern = vi.fn(async (pattern: string) => {
    const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern
    const matched = [...store.keys()].filter((key) => key.startsWith(prefix))
    for (const key of matched) {
      store.delete(key)
    }
    return matched
  })

  const service = new AppTechCacheAuthzService(
    { getNumber, incr, del, set, get, delByPattern } as never,
    { getAccessTokenExpireSeconds: () => AT_TTL } as never,
  )

  return { service, store, getNumber, incr, del, set, get, delByPattern }
}

describe('authz cache：P0-2 版本比较', () => {
  it('accepts-current-version：av === 当前版本 → true，并记一次 hit', async () => {
    const mocks = makeService(3)

    await expect(mocks.service.isVersionCurrent(USER_ID, 3)).resolves.toBe(true)

    const metrics = mocks.service.getMetricsSnapshot()
    expect(metrics.versionChecks).toBe(1)
    expect(metrics.versionCurrent).toBe(1)
    expect(metrics.versionStale).toBe(0)
  })

  it('rejects-stale-version：av 落后 → false，并记一次 stale', async () => {
    const mocks = makeService(4)

    await expect(mocks.service.isVersionCurrent(USER_ID, 3)).resolves.toBe(false)

    const metrics = mocks.service.getMetricsSnapshot()
    expect(metrics.versionStale).toBe(1)
  })

  it('旧 AT 无 av → 按 0 与当前版本比较（版本未 bump 时放行）', async () => {
    const mocks = makeService(0)

    await expect(mocks.service.isVersionCurrent(USER_ID, undefined)).resolves.toBe(true)
  })

  it('authz-02：配置变更只清快照、不动用户版本（旧 AT 仍有效，下一请求重算）', async () => {
    const mocks = makeService(2)
    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:2`, { value: { av: 2 }, ttl: AT_TTL })
    mocks.store.set('AUTH:USER:AUTHZ:other-user:2', { value: { av: 2 }, ttl: AT_TTL })
    mocks.store.set(`AUTH:USER:VERSION:${USER_ID}`, { value: 2 })

    await expect(mocks.service.invalidateAllAuthzSnapshots()).resolves.toBe(2)

    expect(mocks.delByPattern).toHaveBeenCalledWith('AUTH:USER:AUTHZ:*')
    // 用户版本不动 ⇒ 旧 AT 的 av 仍然 current（不强制全员重登）
    await expect(mocks.service.getVersion(USER_ID)).resolves.toBe(2)
    await expect(mocks.service.isVersionCurrent(USER_ID, 2)).resolves.toBe(true)
    // 快照已清空 ⇒ 下一请求 miss 后按新 roleMode 重算
    await expect(mocks.service.getLiveSnapshot(USER_ID, 2)).resolves.toBeNull()
    expect(mocks.store.has(`AUTH:USER:AUTHZ:${USER_ID}:2`)).toBe(false)
    expect(mocks.store.has('AUTH:USER:AUTHZ:other-user:2')).toBe(false)
    expect(mocks.store.has(`AUTH:USER:VERSION:${USER_ID}`)).toBe(true)
  })
})

describe('authz cache：P0-2 bump 与快照', () => {
  it('bumpVersion：版本 +1，且**不**按用户 SCAN 删快照（键含 av，旧键 TTL 自然回收）', async () => {
    const mocks = makeService(1)
    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:1`, { value: { av: 1 }, ttl: AT_TTL })

    await expect(mocks.service.bumpVersion(USER_ID)).resolves.toBe(2)

    expect(mocks.incr).toHaveBeenCalledOnce()
    expect(mocks.delByPattern).not.toHaveBeenCalled()
    // 旧键仍在（不可达但可读），由 TTL 回收 —— 正确性靠键内嵌 av
    expect(mocks.store.has(`AUTH:USER:AUTHZ:${USER_ID}:1`)).toBe(true)
  })

  it('大角色批量 bump：N 个用户只做 INCR，零 SCAN（P1 性能断言）', async () => {
    const mocks = makeService(0)

    await Promise.all(
      Array.from({ length: 500 }, async (_, index) => mocks.service.bumpVersion(`user-${index}`)),
    )

    expect(mocks.incr).toHaveBeenCalledTimes(500)
    expect(mocks.delByPattern).not.toHaveBeenCalled()
  })

  it('setLiveSnapshot：TTL 取 AT 有效期（不是 RT）', async () => {
    const mocks = makeService()

    await mocks.service.setLiveSnapshot(USER_ID, {
      av: 1,
      roleIds: ['role-a'],
      roleNames: ['admin'],
      roleMode: 'combinable',
      currentRole: 'role-a',
      currentRoleName: 'admin',
      mfaSetup: false,
    })

    expect(mocks.set).toHaveBeenCalledOnce()
    expect(mocks.set.mock.calls[0]?.[2]).toMatchObject({ ttl: AT_TTL })
  })

  it('getLiveSnapshot 命中/缺失分别计数', async () => {
    const mocks = makeService()

    await expect(mocks.service.getLiveSnapshot(USER_ID, 1)).resolves.toBeNull()
    await mocks.service.setLiveSnapshot(USER_ID, {
      av: 1,
      roleIds: [],
      roleNames: [],
      roleMode: 'combinable',
      currentRole: null,
      currentRoleName: 'visitor',
      mfaSetup: false,
    })
    await expect(mocks.service.getLiveSnapshot(USER_ID, 1)).resolves.not.toBeNull()

    const metrics = mocks.service.getMetricsSnapshot()
    expect(metrics.liveSnapshotMisses).toBe(1)
    expect(metrics.liveSnapshotHits).toBe(1)
  })
})
