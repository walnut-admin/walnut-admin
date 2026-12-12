import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminRootActor,
  matchesWalnutAdminPermission,
  matchesWalnutAdminPermissionList,
  matchesWalnutAdminPermissionRequirement,
} from './permission-match'
import { Role } from './role'

/**
 * PermissionMatcher 纯函数（跨端唯一实现）。
 * 重点钉住「容易被实现成反向」的三条：
 * - 通配符只在**授予侧**（`system:user:*` / `art.*` 匹配具体需求串，反之不成立）；
 * - `*` 只有 root 能过（非 root 的 `*` 授予串不产生匹配）；
 * - 数组未声明 mode 时 fail-closed（and），不是静默放行。
 *
 * 同文件也覆盖 admin 侧语义：`hasPermission('')` 为 false；`*` 不能被
 * `permissions.includes('*')` 推断成 root（root 判定只能来自服务端权威快照）。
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

  it('授予侧冒号通配符 system:user:* 匹配 system:user:list（含多段与同命名空间动作）', () => {
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user:list')).toBe(true)
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user:read')).toBe(true)
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user:device:list')).toBe(true)
    expect(matchesWalnutAdminPermission(['app:demo:*'], 'app:demo:list')).toBe(true)
  })

  it('冒号通配符不越过命名空间边界 / 前缀本身 / 其他分隔符', () => {
    // 前缀本身（不是它下面的动作）不算命中
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user')).toBe(false)
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user:')).toBe(false)
    // 兄弟命名空间：前缀 system:user: 不能吃掉 system:role:*
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:role:list')).toBe(false)
    // 前缀被更长 token 共享（system:users: 不等于 system:user:）
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:users:list')).toBe(false)
    // 分隔符不能混用：冒号通配不吃点号串，点号通配也不吃冒号串
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user.list')).toBe(false)
    expect(matchesWalnutAdminPermission(['system:user.*'], 'system:user:list')).toBe(false)
  })

  it('`*` 前缀必须有分隔符边界：system:user* / art* 不是通配符', () => {
    expect(matchesWalnutAdminPermission(['system:user*'], 'system:user:list')).toBe(false)
    expect(matchesWalnutAdminPermission(['art*'], 'art.add')).toBe(false)
  })

  it('反向不匹配：需求串带 * 时只认同名精确授予', () => {
    expect(matchesWalnutAdminPermission(['system:user:list'], 'system:user:*')).toBe(false)
    expect(matchesWalnutAdminPermission(['system:user:read'], 'system:user:*')).toBe(false)
    // 同名授予串仍是精确命中（不依赖通配展开）
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user:*')).toBe(true)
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
    // admin hasPermission 的「空 payload 仍返回 false」由此保证
    expect(matchesWalnutAdminPermission([], '')).toBe(false)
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
