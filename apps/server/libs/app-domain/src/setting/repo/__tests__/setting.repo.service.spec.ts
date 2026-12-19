import { POLICY_FAMILY_BY_KEY } from '@walnut-server/auth'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstMigratedAppSettingKeys } from '@walnut-server/const/app/policy-setting'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { AppSettingRepositoryService } from '../setting.repo.service'

/**
 * app_setting 仓库迁移边界（ADR 0045）：
 * - 通用键：findOne + save + after-commit 重提取（原语义）；
 * - 迁移键（IP 黑名单端口等）：委托 PolicyCenterService（唯一策略存储 + revision + 投影），
 *   不写 app_setting；缺 Policy Center 服务时 fail-closed；
 * - 退役键（hkdf / default.role）不可经通用写通道更新；
 * - `extractAppSettingIntoCache` 投影 Policy Center 有效值（含 descriptor 默认值与 fail-closed），
 *   仅缺服务时退回直接读 sys_policy_value 的兼容路径。
 */

interface IEffectiveMockItem {
  key: string
  value: unknown
  readFailed?: boolean
}

function defaultEffectiveItems(overrides: Record<string, unknown> = {}): IEffectiveMockItem[] {
  return [
    ...WalnutAdminConstMigratedAppSettingKeys.map((key) => ({
      key,
      value: Object.hasOwn(overrides, key)
        ? overrides[key]
        : POLICY_FAMILY_BY_KEY.get(key)!.descriptor.defaultValue,
      readFailed: false,
    })),
    // 非迁移策略族不应进入 APP:SETTING 投影
    { key: 'auth.client-policy', value: { status: true }, readFailed: false },
  ]
}

function createService(
  options: {
    docExists?: boolean
    policyCenter?: Record<string, unknown> | null
    queryRows?: unknown
    queryThrows?: boolean
    extraSettingRows?: Array<{ settingKey: string; settingValue: string }>
    effectiveItems?: IEffectiveMockItem[]
    effectiveThrows?: boolean
  } = {},
) {
  const saved: unknown[] = []
  const repository = {
    find: async () => [
      {
        settingKey: 'app.functional.front',
        settingValue: JSON.stringify({ fullScreen: '1' }),
      },
      ...(options.extraSettingRows ?? []),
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
          getEffective: vi.fn(async () => {
            if (options.effectiveThrows === true) throw new Error('policy center read failed')
            return {
              items:
                options.effectiveItems ??
                defaultEffectiveItems({ 'app.global.ipBlackList': ['1.2.3.4'] }),
            }
          }),
        }) as never)

  return {
    service: new AppSettingRepositoryService(dataSource, cacheAppSettings, policyCenter),
    calls,
    saved,
    policyCenter,
    setAppSettings,
  }
}

function projectedOf(ctx: ReturnType<typeof createService>): Record<string, string> {
  return ctx.setAppSettings.mock.calls[0]?.[0] as Record<string, string>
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

  it('extractAppSettingIntoCache：投影全部迁移键的 Policy Center 有效值（含默认值，覆盖 legacy 行与直查行）', async () => {
    const emailValue = {
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    }
    const ctx = createService({
      // 旧 legacy 行 / 直查行都不应覆盖 Policy Center 有效值
      extraSettingRows: [
        { settingKey: 'app.auth.email', settingValue: JSON.stringify({ legacy: true }) },
      ],
      queryRows: [
        { policy_key: 'app.auth.email', value: { authEnable: 0, sendEnable: 0 } },
        { policy_key: 'auth.client-policy', value: { status: true } },
      ],
      effectiveItems: defaultEffectiveItems({
        'app.auth.email': emailValue,
        'app.auth.qrcode': 1,
        'app.global.ipBlackList': ['9.9.9.9'],
      }),
    })
    await ctx.service.extractAppSettingIntoCache()

    expect(ctx.calls).toEqual(['set-cache'])
    const projected = projectedOf(ctx)
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    for (const key of WalnutAdminConstMigratedAppSettingKeys) {
      expect(projected[key], key).toBeTypeOf('string')
    }
    expect(JSON.parse(projected['app.auth.email']!)).toEqual(emailValue)
    expect(JSON.parse(projected['app.auth.qrcode']!)).toBe(1)
    expect(JSON.parse(projected['app.global.ipBlackList']!)).toEqual(['9.9.9.9'])
    expect(JSON.parse(projected['app.auth.opaque']!)).toEqual({
      authEnable: 1,
      register: 1,
      forget: 1,
      change: 1,
    })
    // 非迁移策略族不进入 APP:SETTING 投影
    expect(projected['auth.client-policy']).toBeUndefined()
  })

  it('extractAppSettingIntoCache：旧 app_setting 迁移键遗留行不投影（Policy Center 唯一权威）', async () => {
    const ctx = createService({
      extraSettingRows: [
        {
          settingKey: 'app.auth.email',
          settingValue: JSON.stringify({ authEnable: 0, sendEnable: 0 }),
        },
      ],
    })
    await ctx.service.extractAppSettingIntoCache()
    const projected = projectedOf(ctx)
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    expect(JSON.parse(projected['app.auth.email']!)).toMatchObject({
      authEnable: 1,
      sendEnable: 1,
    })
  })

  it('extractAppSettingIntoCache：readFailed 项按 failClosedValue 投影（读失败不回落宽松默认）', async () => {
    const failClosedEmail = {
      authEnable: 0,
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    }
    const items = defaultEffectiveItems().map((item) =>
      item.key === 'app.auth.email'
        ? Object.assign({}, item, { value: failClosedEmail, readFailed: true })
        : item,
    )
    const ctx = createService({ effectiveItems: items })
    await ctx.service.extractAppSettingIntoCache()
    const projected = projectedOf(ctx)
    expect(JSON.parse(projected['app.auth.email']!)).toEqual(failClosedEmail)
    // 未读失败的通道仍使用 descriptor 默认值
    expect(JSON.parse(projected['app.auth.opaque']!)).toMatchObject({ authEnable: 1 })
  })

  it('extractAppSettingIntoCache：未装配 PolicyCenterService 时退回 sys_policy_value 直查投影（缺失键 failClosed、正值为归一完整对象）', async () => {
    const ctx = createService({
      policyCenter: null,
      queryRows: [
        { policy_key: 'app.auth.email', value: { authEnable: 1, sendEnable: 1 } },
        { policy_key: 'auth.client-policy', value: { status: true } },
      ],
    })
    await ctx.service.extractAppSettingIntoCache()
    expect(ctx.calls).toEqual(['set-cache'])
    const projected = projectedOf(ctx)
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    // 部分对象行经 normalizeFamilyValue 合并 descriptor 默认值，避免缺字段被消费为 0
    expect(JSON.parse(projected['app.auth.email']!)).toEqual({
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    expect(projected['auth.client-policy']).toBeUndefined()
    // 缺行迁移键必须显式投影 failClosedValue（全关 / 空白名单），不能省略
    for (const key of WalnutAdminConstMigratedAppSettingKeys) {
      expect(projected[key], key).toBeTypeOf('string')
    }
    expect(JSON.parse(projected['app.auth.opaque']!)).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    expect(JSON.parse(projected['app.auth.wechat']!)).toEqual({
      authEnable: 0,
      newUserSignup: 0,
      loginLimit: 20,
      loginTtl: 60,
    })
    expect(JSON.parse(projected['app.global.osWhiteList']!)).toEqual([])
    expect(JSON.parse(projected['app.global.browserWhiteList']!)).toEqual([])
    expect(JSON.parse(projected['app.auth.qrcode']!)).toBe(0)
  })

  it('extractAppSettingIntoCache：Policy Center 调用失败时回退直查投影，缺失 / 非法键 failClosed、正值保留', async () => {
    const ctx = createService({
      effectiveThrows: true,
      queryRows: [
        { policy_key: 'app.auth.qrcode', value: 1 },
        { policy_key: 'app.auth.email', value: { authEnable: 9 } },
      ],
    })
    await expect(ctx.service.extractAppSettingIntoCache()).resolves.toBe(1)
    expect(ctx.calls).toEqual(['set-cache'])
    const projected = projectedOf(ctx)
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    expect(JSON.parse(projected['app.auth.qrcode']!)).toBe(1)
    // 非法行不写宽松值，落 failClosed
    expect(JSON.parse(projected['app.auth.email']!)).toMatchObject({
      authEnable: 0,
      sendEnable: 0,
      newUserSignup: 0,
    })
    // 查询无行的迁移键同样显式 failClosed（尤其默认开启的 opaque）
    expect(JSON.parse(projected['app.auth.opaque']!)).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    expect(JSON.parse(projected['app.auth.github']!)).toEqual({
      authEnable: 0,
      newUserSignup: 0,
    })
    expect(JSON.parse(projected['app.global.osWhiteList']!)).toEqual([])
  })

  it('extractAppSettingIntoCache：sys_policy_value 查询失败不阻断通用投影且全部迁移键 failClosed', async () => {
    const ctx = createService({ policyCenter: null, queryThrows: true })
    await expect(ctx.service.extractAppSettingIntoCache()).resolves.toBe(1)
    expect(ctx.calls).toEqual(['set-cache'])
    const projected = projectedOf(ctx)
    expect(projected['app.functional.front']).toBe(JSON.stringify({ fullScreen: '1' }))
    for (const key of WalnutAdminConstMigratedAppSettingKeys) {
      expect(projected[key], key).toBeTypeOf('string')
    }
    expect(JSON.parse(projected['app.auth.opaque']!)).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    // F-02：IP 黑名单读失败 / 缺行时投影 deny-all 哨兵（fail-closed），不是空数组
    expect(JSON.parse(projected['app.global.ipBlackList']!)).toEqual(['*'])
  })

  it('并发投影：extract 与 Policy Center 单键禁用投影共用锁，旧快照不会把 disabled 回滚成 enabled', async () => {
    const opaqueEnabled = { authEnable: 1, register: 1, forget: 1, change: 1 }
    const opaqueDisabled = { authEnable: 0, register: 0, forget: 0, change: 0 }
    const frontValue = JSON.stringify({ fullScreen: 1, search: 0, dark: 0, locale: 0 })
    const table = new Map<string, string>([
      ['app.functional.front', frontValue],
      ['app.auth.opaque', JSON.stringify(opaqueEnabled)],
    ])
    const backend = {
      get: async (key: string) =>
        key === WalnutAdminConstAppCacheKeys.APP_SETTING ? Object.fromEntries(table) : null,
      set: async (key: string, value: unknown) => {
        if (key !== WalnutAdminConstAppCacheKeys.APP_SETTING) return
        table.clear()
        for (const [entryKey, entryValue] of Object.entries(value as Record<string, string>)) {
          table.set(entryKey, entryValue)
        }
      },
    }
    const cacheSettings = new AppTechCacheAppSettingsService(backend as never)

    let resolvePaused!: () => void
    const paused = new Promise<void>((resolve) => {
      resolvePaused = resolve
    })
    let resolveCaptured!: () => void
    const captured = new Promise<void>((resolve) => {
      resolveCaptured = resolve
    })
    let firstRead = true
    const policyCenter = {
      getEffective: async () => {
        // extract 在暂停前已读取到旧的 enabled 快照（模拟策略更新尚未提交时开始 extract）
        const items = defaultEffectiveItems({ 'app.auth.opaque': opaqueEnabled })
        if (firstRead) {
          firstRead = false
          resolveCaptured()
          await paused
        }
        return { items }
      },
    }
    const repository = {
      find: async () => [{ settingKey: 'app.functional.front', settingValue: frontValue }],
      findOne: async () => null,
      save: async (doc: unknown) => doc,
    }
    const dataSource = {
      manager: { getRepository: () => repository, query: async () => [] },
    } as never
    const repoService = new AppSettingRepositoryService(
      dataSource,
      cacheSettings,
      policyCenter as never,
    )

    const extractPromise = repoService.extractAppSettingIntoCache()
    await captured

    // 模拟 Policy Center 单键禁用投影响应（真实路径是 withSettingsProjectionLock + mergeAppSettings）
    let policyUpdateDone = false
    const policyUpdatePromise = cacheSettings
      .runWithProjectionLock(async () =>
        cacheSettings.mergeAppSettings(
          { 'app.auth.opaque': JSON.stringify(opaqueDisabled) },
          { t: WalnutAdminConstAppCacheType.BUILT_IN },
        ),
      )
      .then(() => {
        policyUpdateDone = true
      })

    // extract 持锁期间策略投影必须等待（不能先写 disabled 再被 extract 旧快照覆盖）
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(policyUpdateDone).toBe(false)

    resolvePaused()
    await extractPromise
    await policyUpdatePromise

    expect(JSON.parse(table.get('app.auth.opaque')!)).toEqual(opaqueDisabled)
    expect(table.get('app.functional.front')).toBe(frontValue)
  })
})
