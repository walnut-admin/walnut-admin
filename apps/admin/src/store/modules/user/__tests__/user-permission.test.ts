import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * admin `hasPermission` 与服务端同语义（R2 批次 B1）。
 *
 * 只测纯 store 逻辑；`@/store/constant` 会 import 整个路由表（含 `import.meta.glob`），
 * 与权限判定无关 —— 用最小替身切断，避免把 router 全图拖进单测。
 */
vi.mock('../../../constant', () => ({
  StoreKeys: { USER_PERMISSION: 'USER_PERMISSION' },
}))

const { useAppStoreUserPermission } = await import('../user-permission')

describe('user-permission：与服务端同一份 matcher', () => {
  beforeEach(() => {
    // 每个用例独立 store 实例（store 本身是模块级单例，setPermissions 会覆盖）
    useAppStoreUserPermission().setPermissions([])
  })

  function createStore() {
    return useAppStoreUserPermission()
  }

  it('精确匹配', () => {
    const permission = createStore()
    permission.setPermissions(['system:user:list'])

    expect(permission.hasPermission('system:user:list')).toBe(true)
    expect(permission.hasPermission('system:user:read')).toBe(false)
  })

  it('授予侧通配：system:user:* / art.* 命中具体需求串', () => {
    const permission = createStore()
    permission.setPermissions(['system:user:*', 'art.*'])

    expect(permission.hasPermission('system:user:list')).toBe(true)
    expect(permission.hasPermission('system:user:device:list')).toBe(true)
    expect(permission.hasPermission('art.add')).toBe(true)
    expect(permission.hasPermission('art.add.sub')).toBe(true)
  })

  it('反向不匹配：具体授予不外扩，通配不越过命名空间', () => {
    const permission = createStore()
    permission.setPermissions(['system:user:list', 'art.add'])

    expect(permission.hasPermission('system:user:*')).toBe(false)
    expect(permission.hasPermission('art.*')).toBe(false)

    permission.setPermissions(['system:user:*'])
    expect(permission.hasPermission('system:role:list')).toBe(false)
    expect(permission.hasPermission('system:user')).toBe(false)
  })

  it('`*` 不在前端推断 root：只有 root 的权威快照才能用，但 permissions.includes("*") 不放行', () => {
    const permission = createStore()
    permission.setPermissions(['*'])

    expect(permission.hasPermission('system:user:list')).toBe(false)
    expect(permission.hasPermission('*')).toBe(false)
  })

  it('空 payload fail-closed', () => {
    const permission = createStore()
    permission.setPermissions(['system:user:list'])

    expect(permission.hasPermission('')).toBe(false)
  })

  it('deletePermission / togglePermission 仍是精确增删', () => {
    const permission = createStore()
    permission.setPermissions(['system:user:*', 'system:role:list'])

    permission.deletePermission('system:role:list')
    expect(permission.permissions).toEqual(['system:user:*'])
    // 通配授权不受精确删除影响
    expect(permission.hasPermission('system:role:list')).toBe(false)

    permission.togglePermission('system:role:list')
    expect(permission.hasPermission('system:role:list')).toBe(true)
    permission.togglePermission('system:role:list')
    expect(permission.permissions).toEqual(['system:user:*'])
  })
})
