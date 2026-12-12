import { Role } from '@walnut/contract'
import {
  isWalnutAdminRootActor as contractIsWalnutAdminRootActor,
  matchesWalnutAdminPermission as contractMatchesWalnutAdminPermission,
  matchesWalnutAdminPermissionList as contractMatchesWalnutAdminPermissionList,
  matchesWalnutAdminPermissionRequirement as contractMatchesWalnutAdminPermissionRequirement,
} from '@walnut/contract/permission-match'
import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminRootActor,
  matchesWalnutAdminPermission,
  matchesWalnutAdminPermissionList,
  matchesWalnutAdminPermissionRequirement,
} from '../permission-matcher'

/**
 * re-export smoke：服务端既有 import 路径必须拿到 **contract 的同一函数对象**。
 * 语义用例只在 `@walnut/contract/permission-match.test.ts` 维护一份（B1 下沉后
 * 两套测试会各自腐烂）。这里只钉三件事：
 * - 同名符号是同一引用（不是本地复制的第二份实现）；
 * - 通配 / `*` 仅 root 的行为经由本地路径仍然成立；
 * - `orRole` 纯函数仍可用（但生产无调用方，见 drift spec）。
 */
describe('permissionMatcher：contract re-export', () => {
  it('barrel 导出与 contract 是同一函数引用（没有第二份实现）', () => {
    expect(matchesWalnutAdminPermission).toBe(contractMatchesWalnutAdminPermission)
    expect(matchesWalnutAdminPermissionList).toBe(contractMatchesWalnutAdminPermissionList)
    expect(matchesWalnutAdminPermissionRequirement).toBe(
      contractMatchesWalnutAdminPermissionRequirement,
    )
    expect(isWalnutAdminRootActor).toBe(contractIsWalnutAdminRootActor)
  })

  it('授予侧通配与 `*` 仅 root 经本地路径成立', () => {
    expect(matchesWalnutAdminPermission(['system:user:*'], 'system:user:list')).toBe(true)
    expect(matchesWalnutAdminPermission(['*'], 'system:user:list')).toBe(false)
    expect(matchesWalnutAdminPermission(['*'], 'system:user:list', { isRoot: true })).toBe(true)
  })

  it('orRole 纯函数保留（当前无生产调用方）', () => {
    expect(
      matchesWalnutAdminPermissionRequirement(
        { permissions: [], roleNames: [Role.ROOT] },
        { permissions: 'system:user:delete', orRole: [Role.ROOT] },
      ),
    ).toBe(true)
  })
})
