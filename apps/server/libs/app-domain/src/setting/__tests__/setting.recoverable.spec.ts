import type { EntityManager } from 'typeorm'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminRecoverableRegistry } from '@walnut-server/repository'
import { describe, expect, it, vi } from 'vitest'
import { registerAppSettingRecoverable } from '../setting.recoverable'

/**
 * 设置回收站恢复的值域校验：恢复按快照直插、不走 Service 写通道；脏
 * `app.functional.role`（defaultRole=super/protected/停用）若原样插回，
 * 等于把默认角色提权链重新装回。恢复器必须在 insert 前复用
 * `assertDefaultRoleAssignable`。
 */

const VALID_ROLE_ID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'

function functionalRoleSnapshot(defaultRole: string) {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    settingName: 'functional role',
    settingKey: WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE,
    settingValue: JSON.stringify({
      scope: 'global',
      globalValue: 'combinable',
      localKey: 'roleMode',
      defaultRole,
    }),
    settingType: 'functional',
    remark: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

function createRecovererHarness(
  options: {
    role?: {
      id: string
      roleName: string
      status: boolean
      isSuper?: boolean
      isProtected?: boolean
    } | null
    withRoleRepo?: boolean
  } = {},
) {
  const insert = vi.fn(async () => ({ identifiers: [], generatedMaps: [], raw: [] }))
  const em = {
    getRepository: () => ({ insert }),
  } as unknown as EntityManager

  const roleRepo = {
    findById: vi.fn(async () =>
      options.role === undefined
        ? {
            id: VALID_ROLE_ID,
            roleName: 'operator',
            status: true,
            isSuper: false,
            isProtected: false,
          }
        : options.role,
    ),
  }

  const registry = new WalnutAdminRecoverableRegistry()
  if (options.withRoleRepo === false) {
    registerAppSettingRecoverable(registry)
  } else {
    registerAppSettingRecoverable(registry, roleRepo as never)
  }

  const recoverer = registry.get('AppSetting')
  if (recoverer === undefined) throw new Error('AppSetting recoverer should be registered')

  return { recoverer, insert, roleRepo, em }
}

describe('appSetting recoverer：恢复也必须过 defaultRole 值域校验', () => {
  it('app.functional.role 的 defaultRole 命中 safe role id → 40000，且**不 insert**', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')

    const { recoverer, insert, em } = createRecovererHarness()

    await expect(recoverer.recover(functionalRoleSnapshot(safeRoleId), em)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )

    expect(insert).not.toHaveBeenCalled()
  })

  it('app.functional.role 的 defaultRole 指向 super / protected 角色 → 40000', async () => {
    for (const flags of [{ isSuper: true }, { isProtected: true }]) {
      const { recoverer, insert, em } = createRecovererHarness({
        role: { id: VALID_ROLE_ID, roleName: 'operator', status: true, ...flags },
      })

      await expect(
        recoverer.recover(functionalRoleSnapshot(VALID_ROLE_ID), em),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
      expect(insert).not.toHaveBeenCalled()
    }
  })

  it('合法 defaultRole → 原快照 insert（恢复语义不被收窄）', async () => {
    const { recoverer, insert, em } = createRecovererHarness()
    const snapshot = functionalRoleSnapshot(VALID_ROLE_ID)

    await recoverer.recover(snapshot, em)

    expect(insert).toHaveBeenCalledWith(snapshot)
  })

  it('非 app.functional.role 的设置不查角色，直接恢复', async () => {
    const { recoverer, insert, roleRepo, em } = createRecovererHarness()
    const snapshot = {
      ...functionalRoleSnapshot(VALID_ROLE_ID),
      settingKey: 'app.global.capjs.config',
      settingValue: JSON.stringify({ count: 1 }),
    }

    await recoverer.recover(snapshot, em)

    expect(roleRepo.findById).not.toHaveBeenCalled()
    expect(insert).toHaveBeenCalledWith(snapshot)
  })

  it('未接角色仓库（仅结构登记）恢复 app.functional.role → fail-closed 40000', async () => {
    const { recoverer, insert, em } = createRecovererHarness({ withRoleRepo: false })

    await expect(
      recoverer.recover(functionalRoleSnapshot(VALID_ROLE_ID), em),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(insert).not.toHaveBeenCalled()
  })
})
