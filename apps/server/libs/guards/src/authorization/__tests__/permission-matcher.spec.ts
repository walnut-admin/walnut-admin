import { Role } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminRootActor,
  matchesWalnutAdminPermission,
  matchesWalnutAdminPermissionList,
  matchesWalnutAdminPermissionRequirement,
} from '../permission-matcher'

/**
 * P2-2（2026-12-11）：PermissionMatcher 纯函数。
 *
 * 重点钉住「容易被实现成反向」的三条：
 * - 通配符只在**授予侧**（`art.*` 匹配 `art.add`，反之不成立）；
 * - `*` 只有 root 能过（非 root 的 `*` 授予串不产生匹配）；
 * - 数组未声明 mode 时 fail-closed（and），不是静默放行。
 */
describe('permissionMatcher：单条匹配', () => {
  it('精确匹配', () => {
    expect(matchesWalnutAdminPermission(['system:user:list'], 'system:user:list')).toBe(true)
    expect(matchesWalnutAdminPermission(['system:user:list'], 'system:user:read')).toBe(false)
  })

  it('授予侧通配符 art.* 匹配 art.add / art.add.sub', () => {
    expect(matchesWalnutAdminPermission(['art.*'], 'art.add')).toBe(true)
    expect(matchesWalnutAdminPermission(['art.*'], 'art.add.sub')).toBe(true)
  })

  it('反向不匹配：授予 art.add 不能命中需求 art.*', () => {
    expect(matchesWalnutAdminPermission(['art.add'], 'art.*')).toBe(false)
  })

  it('通配符不匹配空后缀 / 前缀本身', () => {
    expect(matchesWalnutAdminPermission(['art.*'], 'art.')).toBe(false)
    expect(matchesWalnutAdminPermission(['art.*'], 'art')).toBe(false)
    expect(matchesWalnutAdminPermission(['art.*'], 'article.add')).toBe(false)
  })

  it('* 仅 root：非 root 的 * 授予串不产生匹配', () => {
    expect(matchesWalnutAdminPermission(['*'], 'system:user:list', { isRoot: false })).toBe(false)
    expect(matchesWalnutAdminPermission(['*'], 'system:user:list', { isRoot: true })).toBe(true)
  })

  it('需求串为 * 时只有 root 能过（普通用户即便被授予 * 也不行）', () => {
    expect(matchesWalnutAdminPermission(['*'], '*', { isRoot: false })).toBe(false)
    expect(matchesWalnutAdminPermission([], '*', { isRoot: true })).toBe(true)
  })

  it('空需求串 fail-closed', () => {
    expect(matchesWalnutAdminPermission(['system:user:list'], '')).toBe(false)
  })
})

describe('permissionMatcher：数组与 mode', () => {
  it('未声明 mode 时按 and（fail-closed）', () => {
    expect(matchesWalnutAdminPermissionList(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(matchesWalnutAdminPermissionList(['a'], ['a', 'b'])).toBe(false)
  })

  it('显式 or 只需任一命中', () => {
    expect(matchesWalnutAdminPermissionList(['a'], ['a', 'b'], 'or')).toBe(true)
    expect(matchesWalnutAdminPermissionList(['c'], ['a', 'b'], 'or')).toBe(false)
  })

  it('空数组 fail-closed（不是「没有需求 = 放行」）', () => {
    expect(matchesWalnutAdminPermissionList(['a'], [])).toBe(false)
  })

  it('通配符在 and/or 两种 mode 下都按单条语义工作', () => {
    expect(matchesWalnutAdminPermissionList(['art.*'], ['art.add', 'art.update'])).toBe(true)
    expect(matchesWalnutAdminPermissionList(['art.*'], ['art.add', 'other.read'], 'or')).toBe(true)
  })
})

describe('permissionMatcher：完整需求（orRole）', () => {
  it('orRole 命中直接通过（不要求权限串）', () => {
    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: [], roleNames: [Role.DEVELOPER] },
        { permissions: 'system:user:delete', orRole: [Role.ROOT, Role.DEVELOPER] },
      ),
    ).toBe(true)
  })

  it('orRole 未命中时才回落到权限串判定', () => {
    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: ['system:user:delete'], roleNames: [Role.ADMIN] },
        { permissions: 'system:user:delete', orRole: [Role.ROOT] },
      ),
    ).toBe(true)

    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: [], roleNames: [Role.ADMIN] },
        { permissions: 'system:user:delete', orRole: [Role.ROOT] },
      ),
    ).toBe(false)
  })

  it('无 permissions 且 orRole 未命中 → 拒绝', () => {
    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: ['*'], roleNames: [Role.ADMIN], isRoot: false },
        {},
      ),
    ).toBe(false)
  })

  it('isRoot 参与单条 * 判定', () => {
    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: [], roleNames: [Role.ROOT], isRoot: true },
        { permissions: 'anything:at:all' },
      ),
    ).toBe(false)
    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: ['*'], roleNames: [Role.ROOT], isRoot: true },
        { permissions: 'anything:at:all' },
      ),
    ).toBe(true)
  })
})

describe('isWalnutAdminRootActor：与 permission.guard 的 root 短路同口径', () => {
  it('cOMBINE 看 roleNames 是否包含 root（不依赖首位）', () => {
    expect(isWalnutAdminRootActor('combinable', [Role.ADMIN, Role.ROOT], Role.ADMIN)).toBe(true)
    expect(isWalnutAdminRootActor('combinable', [Role.ADMIN], Role.ADMIN)).toBe(false)
  })

  it('sWITCH 只看 currentRoleName', () => {
    expect(isWalnutAdminRootActor('switchable', [Role.ROOT], Role.ADMIN)).toBe(false)
    expect(isWalnutAdminRootActor('switchable', [Role.ADMIN], Role.ROOT)).toBe(true)
  })
})
