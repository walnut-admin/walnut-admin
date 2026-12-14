import type { EntityManager } from 'typeorm'
import { WalnutAdminConstDataScopeMode } from '@walnut-server/const/app/dataScope'
import { WalnutModelName } from '@walnut-server/db'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { SysDeletedService } from '../deleted.service'

/**
 * R2 批次 B3：回收站管理端操作的 service 层数据权限门。
 * 规则（与计划 §5.3 一致）：
 * - `deletedBy === actor` 放行；否则 actor 必须是 ALL；
 * - `SysUser` 快照恢复/物理删除只允许当前 realm 启用的 root/developer
 *   （快照没有 role junction，无法做目标角色判定）；
 * - `deleteMany` 逐行判定，任一不允许整批拒绝（不部分删除）。
 */

const ACTOR = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'

const EM = { marker: 'em' } as unknown as EntityManager

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    deletedId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    modelName: WalnutModelName.APP_DEMO,
    deletedBy: OTHER,
    content: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    ...overrides,
  }
}

function createHarness(
  options: {
    descriptorMode?: string
    rootOrDeveloper?: boolean
    rows?: Record<string, ReturnType<typeof snapshot> | null>
  } = {},
) {
  const rows = options.rows ?? {}
  const basicRepo = {
    readById: vi.fn(async (id: string) => {
      const row = rows[id]
      if (row === null || row === undefined) {
        throw new WalnutAdminExceptionDataNotFound()
      }
      return row
    }),
    findByIdAndDeletedId: vi.fn(
      async (_id: string, _deletedId: string): Promise<ReturnType<typeof snapshot> | undefined> =>
        undefined,
    ),
    deleteRealById: vi.fn(async () => snapshot()),
    deleteRealByIdMany: vi.fn(async (ids: string[]) => ids.map(() => snapshot())),
  }
  const recover = vi.fn(async () => undefined)
  const registry = { get: vi.fn(() => ({ recover })) }
  const dataScope = {
    resolveForUser: vi.fn(async () => ({
      mode: options.descriptorMode ?? WalnutAdminConstDataScopeMode.ALL,
    })),
    isRootOrDeveloperActor: vi.fn(async () => options.rootOrDeveloper ?? false),
    invalidateForUser: vi.fn(async () => undefined),
  }

  const service = new SysDeletedService(
    basicRepo as never,
    { findUserByUserId: vi.fn() } as never,
    registry as never,
    dataScope as never,
  )

  return { service, basicRepo, registry, recover, dataScope }
}

describe('sysDeletedService：recover / deleteMany 数据权限门', () => {
  it('自己删的行：非 ALL 也放行（owner 分支）', async () => {
    const row = snapshot({ deletedBy: ACTOR })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.DEPT,
      rows: { [row.id]: row },
    })

    await expect(
      h.service.recover({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).resolves.toBe(true)
    expect(h.recover).toHaveBeenCalledTimes(1)
  })

  it('他人删的行 + 非 ALL → 40105，且不执行恢复', async () => {
    const row = snapshot({ deletedBy: OTHER })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF,
      rows: { [row.id]: row },
    })

    await expect(
      h.service.recover({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
    expect(h.recover).not.toHaveBeenCalled()
  })

  it('他人删的行 + ALL → 放行', async () => {
    const row = snapshot({ deletedBy: OTHER })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.ALL,
      rows: { [row.id]: row },
    })

    await expect(
      h.service.recover({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).resolves.toBe(true)
  })

  it('sysUser 快照：即使 ALL / 自己删，也要求 root/developer', async () => {
    const row = snapshot({
      deletedBy: ACTOR,
      modelName: WalnutModelName.SYS_USER,
      content: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
    })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.ALL,
      rootOrDeveloper: false,
      rows: { [row.id]: row },
    })

    await expect(
      h.service.recover({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
    expect(h.recover).not.toHaveBeenCalled()
  })

  it('recoverMine：sysUser 快照 + 非 root/developer 属主 → 40105（属主不是恢复账号的依据）', async () => {
    const row = snapshot({
      deletedBy: ACTOR,
      modelName: WalnutModelName.SYS_USER,
      content: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
    })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.ALL,
      rootOrDeveloper: false,
    })
    h.basicRepo.findByIdAndDeletedId.mockResolvedValue(row)

    await expect(
      h.service.recoverMine({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
    expect(h.dataScope.isRootOrDeveloperActor).toHaveBeenCalledWith(ACTOR, EM)
    expect(h.recover).not.toHaveBeenCalled()
    expect(h.basicRepo.deleteRealById).not.toHaveBeenCalled()
  })

  it('recoverMine：sysUser 快照 + root/developer 属主 → 放行恢复', async () => {
    const row = snapshot({
      deletedBy: ACTOR,
      modelName: WalnutModelName.SYS_USER,
      content: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
    })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.ALL,
      rootOrDeveloper: true,
    })
    h.basicRepo.findByIdAndDeletedId.mockResolvedValue(row)

    await expect(
      h.service.recoverMine({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).resolves.toBe(true)
    expect(h.recover).toHaveBeenCalledTimes(1)
    expect(h.basicRepo.deleteRealById).toHaveBeenCalledWith(row.id, EM, { assertAffected: true })
  })

  it('recoverMine：非 sysUser 快照的属主恢复不触发高角色门', async () => {
    const row = snapshot({ deletedBy: ACTOR })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.SELF,
      rootOrDeveloper: false,
    })
    h.basicRepo.findByIdAndDeletedId.mockResolvedValue(row)

    await expect(
      h.service.recoverMine({ id: row.id, deletedId: row.deletedId }, ACTOR, EM),
    ).resolves.toBe(true)
    expect(h.dataScope.resolveForUser).not.toHaveBeenCalled()
    expect(h.dataScope.isRootOrDeveloperActor).not.toHaveBeenCalled()
    expect(h.recover).toHaveBeenCalledTimes(1)
  })

  it('deleteMany：任一 id 越界 → 整批 40105，不部分删除', async () => {
    const own = snapshot({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', deletedBy: ACTOR })
    const other = snapshot({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', deletedBy: OTHER })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.SELF,
      rows: { [own.id]: own, [other.id]: other },
    })

    await expect(h.service.deleteMany([own.id, other.id], ACTOR, EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    expect(h.basicRepo.deleteRealByIdMany).not.toHaveBeenCalled()
  })

  it('deleteMany：全部自己删的行 → 放行', async () => {
    const own = snapshot({ deletedBy: ACTOR })
    const h = createHarness({
      descriptorMode: WalnutAdminConstDataScopeMode.DEPT,
      rows: { [own.id]: own },
    })

    await expect(h.service.deleteMany([own.id], ACTOR, EM)).resolves.toHaveLength(1)
    expect(h.basicRepo.deleteRealByIdMany).toHaveBeenCalledWith([own.id], EM)
  })
})
