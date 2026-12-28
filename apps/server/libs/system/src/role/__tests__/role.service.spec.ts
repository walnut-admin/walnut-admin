import { DBTransactionHooksStore } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { SysRoleService } from '../role.service'

/**
 * 角色写路径的缓存失效时序与显式角色属性保护。
 *
 * 判据：
 * - 事务内**不** bump、不清任何缓存（回滚不误失效）；
 * - 提交后对每个成员 bump 授权版本 + 显式清 `AUTH:USER:AUTHZ:<userId>:*`；
 * - 角色维度派生缓存仍在提交后清理（含改名 / requireMfa 变更）；
 * - bump 必须排在成员快照清理之前（清理是旧 av 键的卫生回收）；
 * - is_protected / is_super / safe UUID 角色不可经 API 修改；内置角色名不可新建 / 改名。
 */

const ROLE_ID = '11111111-1111-4111-8111-111111111111'
const MEMBER_A = '22222222-2222-4222-8222-222222222222'
const MEMBER_B = '33333333-3333-4333-8333-333333333333'

function makeService(roleOverrides: Record<string, unknown> = {}) {
  const role = {
    id: ROLE_ID,
    roleName: 'business',
    status: true,
    dataScope: 1,
    isSuper: false,
    isReadOnly: false,
    requireMfa: true,
    isProtected: false,
    ...roleOverrides,
  }

  const update = vi.fn(async () => ({ ...role, status: false }))
  const create = vi.fn(async (dto: Record<string, unknown>) => ({ ...role, ...dto }))
  const findUserIdsByRoleId = vi.fn(async () => [MEMBER_A, MEMBER_B])
  const findDeptIdsByRoleId = vi.fn(async () => [])
  const findMenuIdsByRoleId = vi.fn(async () => [])
  const delRolePermissions = vi.fn(async () => undefined)
  const delPermissionsForUser = vi.fn(async () => undefined)
  const bumpVersionAfterCommit = vi.fn(async () => undefined)
  const invalidateForUsers = vi.fn(async () => undefined)

  const service = new SysRoleService(
    { update, create } as never,
    {
      findById: vi.fn(async () => role),
      findUserIdsByRoleId,
      findDeptIdsByRoleId,
      findMenuIdsByRoleId,
    } as never,
    { delRolePermissions, delPermissionsForUser } as never,
    { bumpVersionAfterCommit } as never,
    { invalidateForUsers } as never,
    { hasActiveContext: () => false } as never,
  )

  return {
    service,
    update,
    create,
    delRolePermissions,
    delPermissionsForUser,
    bumpVersionAfterCommit,
    invalidateForUsers,
  }
}

describe('roleService.update：after-commit 失效', () => {
  it('事务内只排队；提交后按成员 bump + 清快照，再清角色/data-scope', async () => {
    const mocks = makeService()
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.update(ROLE_ID, { status: false, menus: [] }, {} as never)

      expect(mocks.update).toHaveBeenCalledOnce()
      expect(mocks.bumpVersionAfterCommit).not.toHaveBeenCalled()
      expect(mocks.delPermissionsForUser).not.toHaveBeenCalled()
      expect(mocks.delRolePermissions).not.toHaveBeenCalled()
      expect(mocks.invalidateForUsers).not.toHaveBeenCalled()
      expect(hooks).toHaveLength(1)
    })

    await hooks[0]!()

    expect(mocks.bumpVersionAfterCommit).toHaveBeenCalledTimes(2)
    expect(mocks.bumpVersionAfterCommit).toHaveBeenNthCalledWith(1, MEMBER_A)
    expect(mocks.bumpVersionAfterCommit).toHaveBeenNthCalledWith(2, MEMBER_B)

    expect(mocks.delPermissionsForUser).toHaveBeenCalledTimes(2)
    expect(mocks.delPermissionsForUser).toHaveBeenNthCalledWith(1, MEMBER_A)
    expect(mocks.delPermissionsForUser).toHaveBeenNthCalledWith(2, MEMBER_B)

    expect(mocks.delRolePermissions).toHaveBeenCalledExactlyOnceWith(ROLE_ID)
    expect(mocks.invalidateForUsers).toHaveBeenCalledExactlyOnceWith([MEMBER_A, MEMBER_B])

    // 每个成员的 bump 必须先于该成员的快照清理
    expect(mocks.bumpVersionAfterCommit.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.delPermissionsForUser.mock.invocationCallOrder[0]!,
    )
  })

  it('只改名 → 提交后清角色派生缓存 + 成员版本（角色名是 @HasRole 显式门输入）', async () => {
    const mocks = makeService()
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.update(ROLE_ID, { roleName: 'renamed' }, {} as never)
      expect(mocks.delRolePermissions).not.toHaveBeenCalled()
      expect(hooks).toHaveLength(1)
    })

    await hooks[0]!()

    expect(mocks.bumpVersionAfterCommit).toHaveBeenCalledTimes(2)
    expect(mocks.delPermissionsForUser).toHaveBeenCalledTimes(2)
    expect(mocks.delRolePermissions).toHaveBeenCalledExactlyOnceWith(ROLE_ID)
    // 改名不改变数据权限，不触发描述符失效
    expect(mocks.invalidateForUsers).not.toHaveBeenCalled()
  })

  it('只改 requireMfa → bump 成员版本 + 清角色派生缓存（MFA 义务进快照 requiresMfa）', async () => {
    const mocks = makeService({ requireMfa: true })
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.update(ROLE_ID, { requireMfa: false }, {} as never)
      expect(hooks).toHaveLength(1)
    })

    await hooks[0]!()

    expect(mocks.bumpVersionAfterCommit).toHaveBeenCalledTimes(2)
    expect(mocks.delPermissionsForUser).toHaveBeenCalledTimes(2)
    expect(mocks.delRolePermissions).toHaveBeenCalledExactlyOnceWith(ROLE_ID)
    expect(mocks.invalidateForUsers).not.toHaveBeenCalled()
  })

  it('只改 dataScope → 不 bump 版本，提交后仍清成员快照并失效描述符', async () => {
    const mocks = makeService()
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.update(ROLE_ID, { dataScope: 3 }, {} as never)
      expect(hooks).toHaveLength(1)
    })

    await hooks[0]!()

    expect(mocks.bumpVersionAfterCommit).not.toHaveBeenCalled()
    expect(mocks.delPermissionsForUser).toHaveBeenCalledTimes(2)
    expect(mocks.invalidateForUsers).toHaveBeenCalledExactlyOnceWith([MEMBER_A, MEMBER_B])
  })
})

describe('roleService：显式角色属性与内置名保护', () => {
  it('isProtected 角色更新 → 40000，不调用仓库', async () => {
    const mocks = makeService({ isProtected: true })

    await expect(
      mocks.service.update(ROLE_ID, { description: 'nope' }, {} as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('isSuper 角色更新 → 40000，不调用仓库', async () => {
    const mocks = makeService({ isSuper: true })

    await expect(
      mocks.service.update(ROLE_ID, { requireMfa: false }, {} as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('内置角色名不可通过 API 更新（@HasRole 显式门只认 seed 角色）', async () => {
    const mocks = makeService()

    await expect(
      mocks.service.update(ROLE_ID, { roleName: 'root' }, {} as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('create：普通角色名允许；内置角色名 → 40000', async () => {
    const mocks = makeService()

    await expect(
      mocks.service.create({ roleName: 'auditor', requireMfa: true } as never),
    ).resolves.toBeDefined()
    expect(mocks.create).toHaveBeenCalledTimes(1)

    await expect(
      mocks.service.create({ roleName: 'developer', requireMfa: true } as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })
})
