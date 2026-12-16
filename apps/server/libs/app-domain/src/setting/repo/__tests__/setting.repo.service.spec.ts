import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { AppSettingRepositoryService } from '../setting.repo.service'

/**
 * app_setting 仓库迁移边界（ADR 0045）：
 * - 通用键：findOne + save + after-commit 重提取（原语义）；
 * - 迁移键（IP 黑名单端口等）：委托 PolicyCenterService（唯一策略存储 + revision + 投影），
 *   不写 app_setting；缺 Policy Center 服务时 fail-closed；
 * - 退役键（hkdf / default.role）不可经通用写通道更新；
 * - `extractAppSettingIntoCache` 将 sys_policy_value 的迁移键权威值合并进 APP:SETTING 投影。
 */

function createService(
  options: {
    docExists?: boolean
    policyCenter?: Record<string, unknown> | null
    queryRows?: unknown
    queryThrows?: boolean
  } = {},
) {
  const saved: unknown[] = []
  const repository = {
    find: async () => [
      {
        settingKey: 'app.functional.front',
        settingValue: JSON.stringify({ fullScreen: '1' }),
      },
    ],
    findOne: async () =>
      options.docExists === false
        ? null
        : { settingKey: 'app.functional.front', settingValue: '{}' },
    save: async (doc: unknown) => {
      saved.push(doc)
      return doc
    },
  }
  const calls: string[] = []
  const dataSource = {
    manager: {
      getRepository: () => repository,
      query: async () => {
        if (options.queryThrows) throw new Error('policy table unavailable')
        return options.queryRows ?? []
      },
    },
  } as never
  const setAppSettings = vi.fn(async (_value: unknown, _opt: unknown) => {
    calls.push('set-cache')
  })
  const cacheAppSettings = { setAppSettings } as never
  const policyCenter =
    options.policyCenter === null
      ? undefined
      : ((options.policyCenter ?? {
          updateFamilyValueSystem: vi.fn(async () => {
            calls.push('policy-center-write')
          }),
          getEffective: vi.fn(async () => ({
            items: [
              {
                key: 'app.global.ipBlackList',
                value: ['1.2.3.4'],
                readFailed: false,
              },
            ],
          })),
        }) as never)

  return {
    service: new AppSettingRepositoryService(dataSource, cacheAppSettings, policyCenter),
    calls,
    saved,
    policyCenter,
    setAppSettings,
  }
}

describe('appSettingRepositoryService 迁移键委托 / 投影', () => {
  it('通用键：findOne + save 后重提取缓存', async () => {
    const ctx = createService()

    await ctx.service.updateAppSettingByKey(
      'app.functional.front',
      JSON.stringify({ fullScreen: '0' }),
    )

    expect(ctx.saved).toHaveLength(1)
    expect(ctx.calls).toEqual(['set-cache'])
  })

  it('迁移键 update：委托 Policy Center，不写 app_setting', async () => {
    const ctx = createService()

    await ctx.service.updateAppSettingByKey('app.global.ipBlackList', JSON.stringify(['1.2.3.4']))

    expect(ctx.saved).toEqual([])
    expect(ctx.calls).toEqual(['policy-center-write'])
    const pc = ctx.policyCenter as unknown as {
      updateFamilyValueSystem: ReturnType<typeof vi.fn>
    }
    expect(pc.updateFamilyValueSystem).toHaveBeenCalledWith({
      key: 'app.global.ipBlackList',
      value: JSON.stringify(['1.2.3.4']),
      reason: 'system:app-setting-write',
      em: undefined,
    })
  })

  it('退役键（hkdf / default.role）拒绝写入', async () => {
    for (const key of ['app.crypto.hkdfInfo', 'app.default.role']) {
      const ctx = createService()
      await expect(ctx.service.updateAppSettingByKey(key, '{}')).rejects.toBeInstanceOf(
        WalnutAdminExceptionBadRequest,
      )
      expect(ctx.saved).toEqual([])
    }
  })

  it('迁移键缺 Policy Center 服务时 fail-closed（不回落 app_setting）', async () => {
    const ctx = createService({ policyCenter: null })
    await expect(
      ctx.service.updateAppSettingByKey('app.global.ipBlackList', '[]'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(ctx.saved).toEqual([])
  })

  it('迁移键 find：读 Policy Center effective 值；readFailed 抛错', async () => {
    const ctx = createService()
    await expect(ctx.service.findAppSettingByKey('app.global.ipBlackList')).resolves.toEqual([
      '1.2.3.4',
    ])

    const failing = createService({
      policyCenter: {
        getEffective: async () => ({
          items: [{ key: 'app.global.ipBlackList', value: [], readFailed: true }],
        }),
      },
    })
    await expect(failing.service.findAppSettingByKey('app.global.ipBlackList')).rejects.toThrow(
      /Policy Center effective read failed/,
    )
  })

  it('extractAppSettingIntoCache：合并 sys_policy_value 迁移键权威值（覆盖 legacy 行）', async () => {
    const ctx = createService({
      queryRows: [
        { policy_key: 'app.auth.email', value: { authEnable: 1, sendEnable: 1 } },
        { policy_key: 'auth.client-policy', value: { status: true } },
      ],
    })
    await ctx.service.extractAppSettingIntoCache()

    expect(ctx.calls).toEqual(['set-cache'])
    const projected = ctx.setAppSettings.mock.calls[0]?.[0] as Record<string, string>
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    expect(projected['app.auth.email']).toBe(JSON.stringify({ authEnable: 1, sendEnable: 1 }))
    // 非迁移策略族不进入 APP:SETTING 投影
    expect(projected['auth.client-policy']).toBeUndefined()
  })

  it('extractAppSettingIntoCache：sys_policy_value 查询失败不阻断 legacy 投影', async () => {
    const ctx = createService({ queryThrows: true })
    await expect(ctx.service.extractAppSettingIntoCache()).resolves.toBe(1)
    expect(ctx.calls).toEqual(['set-cache'])
  })
})
