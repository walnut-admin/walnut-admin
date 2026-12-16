import { matchesWalnutAdminPermission, matchesWalnutAdminPermissionList } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { hasPermissionRequirement, isPermissionSatisfied } from './permission-match'

/**
 * 导航权限判定与 `@walnut/contract` 共享 matcher 的 parity：
 * 精确 / 授予侧通配 / 反向不匹配 / `*` 仅 root / 数组 AND 与显式 OR / 数据未到 allow。
 */
describe('isPermissionSatisfied（共享 matcher 薄封装）', () => {
  it('无需求（null / undefined / 空串）恒放行；权限数据未到（null）不隐藏', () => {
    expect(isPermissionSatisfied(null, [])).toBe(true)
    expect(isPermissionSatisfied(undefined, [])).toBe(true)
    expect(isPermissionSatisfied('', [])).toBe(true)
    expect(isPermissionSatisfied('system:user:list', null)).toBe(true)
    expect(isPermissionSatisfied(['a', 'b'], null)).toBe(true)
    expect(isPermissionSatisfied({ permissions: ['a'], mode: 'or' }, null)).toBe(true)
  })

  it('精确匹配与拒绝', () => {
    expect(isPermissionSatisfied('system:user:list', ['system:user:list'])).toBe(true)
    expect(isPermissionSatisfied('system:user:list', ['system:user:read'])).toBe(false)
    expect(isPermissionSatisfied('system:user:list', [])).toBe(false)
  })

  it('授予侧边界通配：`system:user:*` / `art.*` 命中，反向与无边界通配不命中', () => {
    expect(isPermissionSatisfied('system:user:create', ['system:user:*'])).toBe(true)
    expect(isPermissionSatisfied('art.add.sub', ['art.*'])).toBe(true)
    expect(isPermissionSatisfied('system:user:*', ['system:user:create'])).toBe(false)
    expect(isPermissionSatisfied('art.add', ['art*'])).toBe(false)
    expect(isPermissionSatisfied('art.add', ['art.*'])).toBe(true)
    expect(isPermissionSatisfied('system:user:list', ['system:user:*'])).toBe(true)
  })

  it('`*` 仅 root 生效：非 root 的授予串 * 不产生匹配，需求 * 只在 isRoot 时通过', () => {
    expect(isPermissionSatisfied('system:user:list', ['*'])).toBe(false)
    expect(isPermissionSatisfied('system:user:list', ['*'], { isRoot: true })).toBe(true)
    expect(isPermissionSatisfied('*', ['system:user:list'])).toBe(false)
    expect(isPermissionSatisfied('*', [], { isRoot: true })).toBe(true)
  })

  it('数组缺省 AND（fail-closed）；空数组不解释为“人人可过”', () => {
    expect(isPermissionSatisfied(['a', 'b'], ['a'])).toBe(false)
    expect(isPermissionSatisfied(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(isPermissionSatisfied(['art.add', 'art.update'], ['art.*'])).toBe(true)
    expect(isPermissionSatisfied([], ['a'])).toBe(false)
  })

  it('显式 OR：任一命中通过，未命中拒绝；支持单串 permissions', () => {
    expect(isPermissionSatisfied({ permissions: ['a', 'b'], mode: 'or' }, ['b'])).toBe(true)
    expect(isPermissionSatisfied({ permissions: ['a', 'b'], mode: 'or' }, ['c'])).toBe(false)
    expect(isPermissionSatisfied({ permissions: ['a', 'b'], mode: 'and' }, ['b'])).toBe(false)
    expect(isPermissionSatisfied({ permissions: 'a', mode: 'or' }, ['a'])).toBe(true)
    expect(isPermissionSatisfied({ permissions: null }, ['a'])).toBe(false)
  })

  it('与 @walnut/contract matcher 同结果（单串 / 列表 parity）', () => {
    const grantSets = [
      ['system:user:list'],
      ['system:user:*'],
      ['art.*'],
      ['*'],
      [],
      ['system:user:list', 'art.add'],
    ]
    const requirements = ['system:user:list', 'system:user:read', 'art.add', 'art.add.sub', '*']

    for (const granted of grantSets) {
      for (const required of requirements) {
        expect(isPermissionSatisfied(required, granted)).toBe(
          matchesWalnutAdminPermission(granted, required),
        )
        expect(isPermissionSatisfied(required, granted, { isRoot: true })).toBe(
          matchesWalnutAdminPermission(granted, required, { isRoot: true }),
        )
      }
    }

    const listRequirements = ['a', 'b']
    for (const granted of [['a'], ['a', 'b'], ['art.*'], []]) {
      expect(isPermissionSatisfied(listRequirements, granted)).toBe(
        matchesWalnutAdminPermissionList(granted, listRequirements, 'and'),
      )
      expect(isPermissionSatisfied({ permissions: listRequirements, mode: 'or' }, granted)).toBe(
        matchesWalnutAdminPermissionList(granted, listRequirements, 'or'),
      )
    }
  })

  it('hasPermissionRequirement 识别空需求', () => {
    expect(hasPermissionRequirement(null)).toBe(false)
    expect(hasPermissionRequirement('')).toBe(false)
    expect(hasPermissionRequirement([])).toBe(false)
    expect(hasPermissionRequirement([''])).toBe(false)
    expect(hasPermissionRequirement('a')).toBe(true)
    expect(hasPermissionRequirement(['a'])).toBe(true)
    expect(hasPermissionRequirement({ permissions: [], mode: 'and' })).toBe(false)
    expect(hasPermissionRequirement({ permissions: ['a'], mode: 'or' })).toBe(true)
  })
})
