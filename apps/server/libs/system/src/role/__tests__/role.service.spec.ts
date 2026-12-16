import type { WalnutRealmWriteActor } from '../../realm-write'
import { DBTransactionHooksStore } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { SysRoleService } from '../role.service'

/**
 * 角色写路径的缓存失效时序。
 *
 * 判据：
 * - 事务内**不** bump、不清任何缓存（回滚不误失效）；
 * - 提交后对每个成员 bump 授权版本 + 显式清 `AUTH:USER:AUTHZ:<userId>:*`；
 * - 角色维度 / realm 维度派生缓存仍在提交后清理（含改名）；
 * - bump 必须排在成员快照清理之前（清理是旧 av 键的卫生回收）。
 */

const ROLE_ID = '11111111-1111-4111-8111-111111111111'
const MEMBER_A = '22222222-2222-4222-8222-222222222222'
const MEMBER_B = '33333333-3333-4333-8333-333333333333'

function makeService(roleOverrides: Record<string, unknown> = {}) {
  const role = {
    id: ROLE_ID,
    roleName: 'business',
    realm: 'admin',
    status: true,
    dataScope: 1,
    ...roleOverrides,
  }

  const update = vi.fn(async () => ({ ...role, status: false }))
  const findUserIdsByRoleId = vi.fn(async () => [MEMBER_A, MEMBER_B])
  const findDeptIdsByRoleId = vi.fn(async () => [])
  const findMenuIdsByRoleId = vi.fn(async () => [])
  const delRolePermissions = vi.fn(async () => undefined)
  const delRealmPermissions = vi.fn(async () => undefined)
  const delPermissionsForUser = vi.fn(async () => undefined)
  const bumpVersionAfterCommit = vi.fn(async () => undefined)
  const bumpVersion = vi.fn(async () => 1)
  const invalidateForUsers = vi.fn(async () => undefined)
  const isRootActor = vi.fn(async () => false)

  const service = new SysRoleService(
    { update } as never,
    {
      findById: vi.fn(async () => role),
      findUserIdsByRoleId,
      findDeptIdsByRoleId,
      findMenuIdsByRoleId,
    } as never,
    { delRolePermissions, delRealmPermissions, delPermissionsForUser } as never,
    { bumpVersion, bumpVersionAfterCommit } as never,
    { invalidateForUsers, isRootActor } as never,
    { hasActiveContext: () => false } as never,
  )

  return {
    service,
    update,
    delRolePermissions,
    delRealmPermissions,
    delPermissionsForUser,
    bumpVersion,
    bumpVersionAfterCommit,
    invalidateForUsers,
    isRootActor,
  }
}

describe('roleService.update：after-commit 失效', () => {
  it('事务内只排队；提交后按成员 bump + 清快照，再清角色/realm/data-scope', async () => {
    const mocks = makeService()
    const hooks: Array<() => Promise<void>> = []

    await DBTransactionHooksStore.run(hooks, async () => {
      await mocks.service.update(ROLE_ID, { status: false, menus: [] }, {} as never)

      expect(mocks.update).toHaveBeenCalledOnce()
      expect(mocks.bumpVersionAfterCommit).not.toHaveBeenCalled()
      expect(mocks.bumpVersion).not.toHaveBeenCalled()
      expect(mocks.delPermissionsForUser).not.toHaveBeenCalled()
      expect(mocks.delRolePermissions).not.toHaveBeenCalled()
      expect(mocks.delRealmPermissions).not.toHaveBeenCalled()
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
    expect(mocks.delRealmPermissions).toHaveBeenCalledExactlyOnceWith('admin')
    expect(mocks.invalidateForUsers).toHaveBeenCalledExactlyOnceWith([MEMBER_A, MEMBER_B])

    // 每个成员的 bump 必须先于该成员的快照清理
    expect(mocks.bumpVersionAfterCommit.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.delPermissionsForUser.mock.invocationCallOrder[0]!,
    )
  })

  it('只改名 → 提交后清角色/realm 派生缓存 + 成员版本（visitor 语义依赖角色名）', async () => {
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
    expect(mocks.delRealmPermissions).toHaveBeenCalledExactlyOnceWith('admin')
    // 改名不改变数据权限，不触发描述符失效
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

describe('roleService.update：realm-write 判据（BE-09）', () => {
  const nonRootActor: WalnutRealmWriteActor = {
    roleMode: 'switchable',
    roleNames: ['admin'],
    currentRoleName: 'admin',
  }
  const rootActor: WalnutRealmWriteActor = {
    roleMode: 'switchable',
    roleNames: ['root'],
    currentRoleName: 'root',
  }

  it('非 root 更新 app realm 角色 → 40000；root / 系统通道放行', async () => {
    const appMocks = makeService({ realm: 'app' })
    const dto = { description: 'updated' }

    await expect(
      appMocks.service.update(ROLE_ID, dto, undefined, nonRootActor),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(appMocks.update).not.toHaveBeenCalled()

    await expect(appMocks.service.update(ROLE_ID, dto, undefined, rootActor)).resolves.toBeDefined()

    const systemMocks = makeService({ realm: 'app' })
    await expect(systemMocks.service.update(ROLE_ID, dto)).resolves.toBeDefined()
  })

  it('非 root 更新 admin realm 角色保持放行（默认域不收紧）', async () => {
    const mocks = makeService({ realm: 'admin' })

    await expect(
      mocks.service.update(ROLE_ID, { description: 'updated' }, undefined, nonRootActor),
    ).resolves.toBeDefined()
  })

  it('有 userId 时按 effective 角色解析 root（不信任 AT 快照的 root 字段）', async () => {
    const appMocks = makeService({ realm: 'app' })
    // 快照看起来是 root（roleMode combinable + roleNames 含 root），effective 解析为 false → 拒绝
    const staleRootActor: WalnutRealmWriteActor = {
      userId: 'actor-1',
      roleMode: 'combinable',
      roleNames: ['root'],
      currentRoleName: 'root',
    }
    await expect(
      appMocks.service.update(ROLE_ID, { description: 'nope' }, undefined, staleRootActor),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(appMocks.isRootActor).toHaveBeenCalledWith('actor-1', undefined)

    // 快照看起来不是 root，但 effective 解析为 true → 放行
    appMocks.isRootActor.mockResolvedValueOnce(true)
    const lowSnapshotRootActor: WalnutRealmWriteActor = {
      userId: 'actor-2',
      roleMode: 'switchable',
      roleNames: ['business'],
      currentRoleName: 'business',
    }
    await expect(
      appMocks.service.update(
        ROLE_ID,
        { description: 'root effective' },
        undefined,
        lowSnapshotRootActor,
      ),
    ).resolves.toBeDefined()
  })
})
