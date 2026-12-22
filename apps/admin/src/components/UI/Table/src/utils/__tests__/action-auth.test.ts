import { describe, expect, it } from 'vitest'
import { getBuiltInActionAuth } from '../action-auth'

const auths = {
  list: 'system:user:list',
  create: 'system:user:create',
  read: 'system:user:read',
  update: 'system:user:update',
  delete: 'system:user:delete',
}

describe('getBuiltInActionAuth：行内动作权限映射', () => {
  it('read（文案/图标都是「编辑」）必须用 update 权限，不能用 read 权限', () => {
    expect(getBuiltInActionAuth('read', auths)).toBe('system:user:update')
    expect(getBuiltInActionAuth('read', auths)).not.toBe('system:user:read')
  })

  it('detail（只读查看）用 read 权限；不能因为 read 映射改了就失去查看入口', () => {
    expect(getBuiltInActionAuth('detail', auths)).toBe('system:user:read')
  })

  it('create 保持 create 权限', () => {
    expect(getBuiltInActionAuth('create', auths)).toBe('system:user:create')
  })

  it('未配置 auths.update 的旧表：read 回退 read（兼容既有调用方）', () => {
    expect(getBuiltInActionAuth('read', { read: 'legacy:read' })).toBe('legacy:read')
    expect(getBuiltInActionAuth('read', undefined)).toBeUndefined()
    expect(getBuiltInActionAuth('detail', undefined)).toBeUndefined()
  })

  it('只有 update 没有 read 的角色：能看到编辑、不能看到只读详情', () => {
    const updateOnly = { update: 'system:user:update' }
    expect(getBuiltInActionAuth('read', updateOnly)).toBe('system:user:update')
    expect(getBuiltInActionAuth('detail', updateOnly)).toBeUndefined()
  })
})
