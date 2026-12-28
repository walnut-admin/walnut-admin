import { describe, expect, it, vi } from 'vitest'
import { AppTechCachePermissionsService } from '../permissions.cache'

/**
 * 权限派生缓存。
 * 最终形态（与 `authz.cache.ts` 的用户级快照配合）：
 * 1. 角色维度 `AUTH:ROLE:PERMISSIONS:<roleId>`：跨用户共享；角色变更只清这一层，成员侧靠 `bumpVersion` 让 `AUTH:USER:AUTHZ:<userId>:<av>` 旧键不可达；
 * 2. 全局维度 `AUTH:GLOBAL:PERMISSIONS`：super 的全菜单权限串（中性命名的单一键）；
 * 3. 用户维度**不再有第二份角色/权限拷贝**：`delPermissionsForUser` 只按 pattern 清理该用户的用户级快照（卫生回收），`delAllPermissions` 在菜单内容变更时全清角色 / 全局 / 用户快照（菜单内容不 bump 用户版本）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'
const ROLE_ID = '33333333-3333-4333-8333-333333333333'
const AT_TTL = 900

function makeService() {
  const store = new Map<string, { value: unknown; ttl: number }>()

  const set = vi.fn(async (key: string, value: unknown, options: { ttl: number }) => {
    store.set(key, { value, ttl: options.ttl })
  })
  const get = vi.fn(async (key: string) => store.get(key)?.value ?? null)
  const del = vi.fn(async (key: string) => {
    const existed = store.has(key)
    store.delete(key)
    return existed ? true : null
  })
  const delByPattern = vi.fn(async (pattern: string) => {
    const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern
    const matched = [...store.keys()].filter((key) => key.startsWith(prefix))
    for (const key of matched) {
      store.delete(key)
    }
    return matched
  })

  const bumpGeneration = vi.fn(async () => 1)

  const service = new AppTechCachePermissionsService(
    { get, set, del, delByPattern } as never,
    { getAccessTokenExpireSeconds: () => AT_TTL } as never,
    { bumpGeneration } as never,
  )

  return { service, store, set, get, del, delByPattern, bumpGeneration }
}

describe('permissions cache：P2-3 角色 / 全局维度', () => {
  it('角色权限串按键共享、TTL = AT，删除只命中 roleId', async () => {
    const mocks = makeService()

    await mocks.service.setRolePermissions(ROLE_ID, ['art.add', 'art.list'])

    const key = `AUTH:ROLE:PERMISSIONS:${ROLE_ID}`
    expect(mocks.store.get(key)?.value).toEqual(['art.add', 'art.list'])
    expect(mocks.store.get(key)?.ttl).toBe(AT_TTL)
    await expect(mocks.service.getRolePermissions(ROLE_ID)).resolves.toEqual([
      'art.add',
      'art.list',
    ])

    await mocks.service.delRolePermissions(ROLE_ID)
    await expect(mocks.service.getRolePermissions(ROLE_ID)).resolves.toBeNull()
  })

  it('全局全量权限串独立成键（super 全菜单不受角色维度影响）', async () => {
    const mocks = makeService()

    await mocks.service.setGlobalPermissions(['system:user:list'])
    await mocks.service.setRolePermissions(ROLE_ID, ['art.add'])

    await mocks.service.delRolePermissions(ROLE_ID)

    await expect(mocks.service.getGlobalPermissions()).resolves.toEqual(['system:user:list'])
    expect(mocks.store.has('AUTH:GLOBAL:PERMISSIONS')).toBe(true)
  })
})

describe('permissions cache：P2-3 用户级快照的卫生清理', () => {
  it('delPermissionsForUser 只清该用户的 AUTH:USER:AUTHZ 键（不做第二份拷贝）', async () => {
    const mocks = makeService()

    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:0`, { value: {}, ttl: AT_TTL })
    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:1`, { value: {}, ttl: AT_TTL })
    mocks.store.set(`AUTH:USER:AUTHZ:${OTHER_USER_ID}:1`, { value: {}, ttl: AT_TTL })
    mocks.store.set(`AUTH:ROLE:PERMISSIONS:${ROLE_ID}`, { value: [], ttl: AT_TTL })

    await mocks.service.delPermissionsForUser(USER_ID)

    expect(mocks.store.has(`AUTH:USER:AUTHZ:${USER_ID}:0`)).toBe(false)
    expect(mocks.store.has(`AUTH:USER:AUTHZ:${USER_ID}:1`)).toBe(false)
    expect(mocks.store.has(`AUTH:USER:AUTHZ:${OTHER_USER_ID}:1`)).toBe(true)
    expect(mocks.store.has(`AUTH:ROLE:PERMISSIONS:${ROLE_ID}`)).toBe(true)
  })

  it('delAllPermissions 清角色 / 全局 / 用户快照（菜单内容变更不 bump 用户版本）', async () => {
    const mocks = makeService()

    mocks.store.set(`AUTH:ROLE:PERMISSIONS:${ROLE_ID}`, { value: [], ttl: AT_TTL })
    mocks.store.set('AUTH:GLOBAL:PERMISSIONS', { value: [], ttl: AT_TTL })
    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:1`, { value: {}, ttl: AT_TTL })

    await mocks.service.delAllPermissions()

    expect(mocks.store.size).toBe(0)
    // 先 bump 全局世代，并发回写的旧派生快照在读侧即失效
    expect(mocks.bumpGeneration).toHaveBeenCalledOnce()
  })

  it('delAllPermissions 的 AUTH:USER:AUTHZ:* 前缀不清世代键（世代键用下划线，避免被通配命中）', async () => {
    const mocks = makeService()

    mocks.store.set(`AUTH:USER:AUTHZ:${USER_ID}:1`, { value: {}, ttl: AT_TTL })
    mocks.store.set('AUTH:USER:AUTHZ_GEN', { value: 1, ttl: 0 })

    await mocks.service.delAllPermissions()

    expect(mocks.store.has(`AUTH:USER:AUTHZ:${USER_ID}:1`)).toBe(false)
    // 世代键若被一起删掉会回落 0，旧世代回写窗口重新打开
    expect(mocks.store.has('AUTH:USER:AUTHZ_GEN')).toBe(true)
  })
})
