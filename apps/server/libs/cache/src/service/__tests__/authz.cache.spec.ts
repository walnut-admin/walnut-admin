import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheAuthzService } from '../authz.cache'

/**
 * /：授权版本与实时快照的缓存层契约。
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
  let generation = 0
  const store = new Map<string, unknown>()

  const getNumber = vi.fn(async (key: string) => {
    if (key.includes('AUTH:USER:VERSION') && version !== 0) return version
    if (key.includes('AUTH:USER:AUTHZ_GEN')) return generation
    return 0
  })
  const incr = vi.fn(async (key: string) => {
    if (key.includes('AUTH:USER:AUTHZ_GEN')) {
      generation += 1
      return generation
    }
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

describe('authz cache：全局世代（菜单/权限内容变更的并发回写闸）', () => {
  it('setLiveSnapshot 自动写入当前世代；bumpGeneration 后旧世代快照不再命中', async () => {
    const mocks = makeService()

    await mocks.service.setLiveSnapshot(USER_ID, {
      av: 0,
      roleIds: ['role-a'],
      roleNames: ['admin'],
      roleMode: 'combinable',
      currentRole: 'role-a',
      currentRoleName: 'admin',
      mfaSetup: false,
    })
    // 写入时补读出 generation=0
    expect(mocks.store.get(`AUTH:USER:AUTHZ:${USER_ID}:0`)).toMatchObject({
      value: { generation: 0 },
    })
    await expect(mocks.service.getLiveSnapshot(USER_ID, 0)).resolves.not.toBeNull()

    await expect(mocks.service.bumpGeneration()).resolves.toBe(1)

    // 旧世代快照即使键还在也不得被读（模拟「全清后并发回写旧派生值」）
    await expect(mocks.service.getLiveSnapshot(USER_ID, 0)).resolves.toBeNull()
  })

  it('invalidateAllAuthzSnapshots 先 bump 世代再全清（旧世代回写不可读）', async () => {
    const mocks = makeService(2)
    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:2`, {
      value: { av: 2, generation: 0 },
      ttl: AT_TTL,
    })
    mocks.store.set('AUTH:USER:AUTHZ_GEN', { value: 1, ttl: 0 })

    await expect(mocks.service.invalidateAllAuthzSnapshots()).resolves.toBe(1)

    // incr 的 key 是世代键，不是用户版本键
    expect(mocks.incr).toHaveBeenCalledWith('AUTH:USER:AUTHZ_GEN')
    // 世代键不在 AUTH:USER:AUTHZ:* 通配内，必须保留（否则回落 0 会重开旧世代窗口）
    expect(mocks.store.has('AUTH:USER:AUTHZ_GEN')).toBe(true)
    // 模拟清理后又有一个使用旧世代回写的快照
    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:2`, {
      value: { av: 2, generation: 0 },
      ttl: AT_TTL,
    })
    await expect(mocks.service.getLiveSnapshot(USER_ID, 2)).resolves.toBeNull()
  })
})

describe('authz cache：R3-B0 authzVersion 失配指标', () => {
  function makeMetricService() {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const service = new AppTechCacheAuthzService(
      {
        getNumber: async (key: string) => (key.includes('AUTH:USER:VERSION') ? 4 : 0),
        incr: async () => 1,
        del: async () => true,
        set: async () => undefined,
        get: async () => null,
        delByPattern: async () => [],
      } as never,
      { getAccessTokenExpireSeconds: () => AT_TTL } as never,
      undefined,
      authMetrics,
    )
    return { service, metricsService }
  }

  async function readMismatch(metricsService: MetricsService) {
    const values = (await metricsService
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.authzVersionMismatch)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    return values.values
  }

  it('落后版本按 source=http / ws 分别计数（同一进程内）', async () => {
    const { service, metricsService } = makeMetricService()

    await expect(service.isVersionCurrent(USER_ID, 3, 'http')).resolves.toBe(false)
    await expect(service.isVersionCurrent(USER_ID, 3, 'ws')).resolves.toBe(false)
    await expect(service.isVersionCurrent(USER_ID, 4, 'http')).resolves.toBe(true)

    expect(await readMismatch(metricsService)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { source: 'http' }, value: 1 }),
        expect.objectContaining({ labels: { source: 'ws' }, value: 1 }),
      ]),
    )
  })
})
