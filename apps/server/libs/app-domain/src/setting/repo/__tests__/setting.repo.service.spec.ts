import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it } from 'vitest'
import { AppSettingRepositoryService } from '../setting.repo.service'

/**
 * / L2+ S1：`updateAppSettingByKey` 也是设置写通道（ip.service 等消费）。
 * 写的是 `app.functional.role` 时必须 bump 数据权限 epoch；其他 key 不 bump；
 * 目标行不存在（静默无操作）时没有真实写入，不 bump。
 */

function createService(docExists: boolean) {
  const saved: unknown[] = []
  const repository = {
    find: async () => [],
    findOne: async () =>
      docExists ? { settingKey: 'app.functional.role', settingValue: '{}' } : null,
    save: async (doc: unknown) => {
      saved.push(doc)
      return doc
    },
  }

  const calls: string[] = []
  const dataSource = { manager: { getRepository: () => repository } } as never
  const cacheAppSettings = {
    setAppSettings: async () => {
      calls.push('extract')
    },
  } as never
  const dataScope = {
    bumpEpoch: async () => {
      calls.push('bump')
    },
  } as never
  const cacheAuthz = {
    invalidateAllAuthzSnapshots: async () => {
      calls.push('invalidate-authz')
    },
  } as never

  const roleRepoService = {
    findById: async (id: string) => ({
      id,
      roleName: 'visitor',
      status: true,
      realm: 'admin',
    }),
  } as never

  return {
    service: new AppSettingRepositoryService(
      dataSource,
      cacheAppSettings,
      cacheAuthz,
      dataScope,
      roleRepoService,
    ),
    calls,
    saved,
  }
}

describe('updateAppSettingByKey → 数据权限 epoch / 全局 authz 世代', () => {
  it('写 app.functional.role：重提取缓存后 bump 数据权限 + 全局 authz 世代（AUTHZ-02）', async () => {
    const ctx = createService(true)

    await ctx.service.updateAppSettingByKey(
      'app.functional.role',
      JSON.stringify({ defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6' }),
    )

    expect(ctx.calls).toEqual(['extract', 'bump', 'invalidate-authz'])
    expect(ctx.saved).toHaveLength(1)
  })

  it('写 app.functional.role 的 defaultRole=safe role → 40000，且不落库', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const ctx = createService(true)

    await expect(
      ctx.service.updateAppSettingByKey(
        'app.functional.role',
        JSON.stringify({ defaultRole: safeRoleId }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(ctx.saved).toHaveLength(0)
    expect(ctx.calls).toEqual([])
  })

  it('写其他 key：只重提取，不 bump', async () => {
    const ctx = createService(true)

    await ctx.service.updateAppSettingByKey('app.global.ipBlackList', '[]')

    expect(ctx.calls).toEqual(['extract'])
  })

  it('目标 key 不存在（静默无操作）：不 bump', async () => {
    const ctx = createService(false)

    await ctx.service.updateAppSettingByKey(
      'app.functional.role',
      JSON.stringify({ defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6' }),
    )

    expect(ctx.calls).toEqual(['extract'])
    expect(ctx.saved).toHaveLength(0)
  })
})
