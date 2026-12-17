import { Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { describe, expect, it, vi } from 'vitest'

import { APP_SETTINGS_MEMO_TTL_MS, AppTechCacheAppSettingsService } from '../appSettings.cache'

// L3 配套单测：appSettings 读取 memo 化（进程内缓存）后的语义钉子 ——
// 1. memo 命中不再打 Redis；2. setAppSettings 写后同进程读立即见新值（失效生效）；
// 3. null 不入 memo（Redis 未预热/被清空可自愈）；4. 解析失败走默认值且不污染 memo。

function createService(
  redisMap: Map<string, unknown>,
  bus?: { emit: ReturnType<typeof vi.fn>; registerReconnectHandler?: ReturnType<typeof vi.fn> },
) {
  const getSpy = vi.fn(async (key: string) => redisMap.get(key) ?? null)
  const setSpy = vi.fn(async (key: string, value: unknown) => {
    redisMap.set(key, value)
  })
  const cacheService = { get: getSpy, set: setSpy } as unknown as ConstructorParameters<
    typeof AppTechCacheAppSettingsService
  >[0]

  const service = new AppTechCacheAppSettingsService(cacheService, bus as never)
  return { service, getSpy, setSpy }
}

function fullEmail(overrides: Record<string, unknown> = {}) {
  return {
    authEnable: 0,
    sendEnable: 0,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 5,
    sendTtl: 600,
    newUserSignup: 0,
    dailyLimit: 0,
    ...overrides,
  }
}

function fullWechat(overrides: Record<string, unknown> = {}) {
  return { authEnable: 0, newUserSignup: 0, loginLimit: 20, loginTtl: 60, ...overrides }
}

function seedKey(overrides: Record<string, unknown> = {}) {
  return { [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(fullEmail(overrides)) }
}

describe('appSettings cache service：L3 进程内 memo', () => {
  it('getSetting：首次走 Redis GET + parse，二次命中 memo 不再打 Redis', async () => {
    const redisMap = new Map([
      [WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 1 })],
    ])
    const { service, getSpy } = createService(redisMap)

    const first = await service.getAuthEmailConfig()
    expect(first.authEnable).toBe(1)
    expect(getSpy).toHaveBeenCalledTimes(1)

    const second = await service.getAuthEmailConfig()
    expect(second.authEnable).toBe(1)
    expect(getSpy).toHaveBeenCalledTimes(1)
  })

  it('setAppSettings 写后失效：同进程读立即见新值（不读旧 memo）', async () => {
    const redisMap = new Map([
      [WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 0 })],
    ])
    const { service } = createService(redisMap)

    await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 0 })

    // 写路径（extractAppSettingIntoCache 同款调用面）换上新值
    await service.setAppSettings(seedKey({ authEnable: 1 }), {
      t: WalnutAdminConstAppCacheType.BUILT_IN,
    })

    await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 1 })
  })

  it('getAppSettings：memo 命中不发 Redis；null 不入 memo（删 key 后可自愈）', async () => {
    const redisMap = new Map<string, unknown>()
    const { service, getSpy } = createService(redisMap)

    // 冷读：null（不抛错，消费端 guard 按「cache missing」放行）
    await expect(service.getAppSettings()).resolves.toBeNull()
    expect(getSpy).toHaveBeenCalledTimes(1)

    // 二次读：null 未被 memo，仍打 Redis（自愈通道）
    await expect(service.getAppSettings()).resolves.toBeNull()
    expect(getSpy).toHaveBeenCalledTimes(2)

    // Redis 里出现值后（外部预热/他通道写入），下次读拿到并 memo
    redisMap.set(WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 1 }))
    await expect(service.getAppSettings()).resolves.toMatchObject(seedKey({ authEnable: 1 }))
    expect(getSpy).toHaveBeenCalledTimes(3)

    await expect(service.getAppSettings()).resolves.toMatchObject(seedKey({ authEnable: 1 }))
    expect(getSpy).toHaveBeenCalledTimes(3)
  })

  it('getSetting：值缺失/坏 JSON → 默认值兜底，且不把失败结果写进 memo', async () => {
    const redisMap = new Map([
      [
        WalnutAdminConstAppCacheKeys.APP_SETTING,
        { [WalnutAdminConstAppSettingKeys.APP_AUTH_MFA]: 'not-json' },
      ],
    ])
    const { service } = createService(redisMap)

    const fallback = await service.getAuthMfaConfig()
    expect(fallback).toEqual({ methodsRequiredCount: 1 })

    // 走真实写路径（setAppSettings 会清 memo）修复数据后，同 key 重读不再落默认值
    await service.setAppSettings(
      {
        [WalnutAdminConstAppSettingKeys.APP_AUTH_MFA]: JSON.stringify({ methodsRequiredCount: 2 }),
      },
      { t: WalnutAdminConstAppCacheType.BUILT_IN },
    )
    await expect(service.getAuthMfaConfig()).resolves.toEqual({ methodsRequiredCount: 2 })
  })

  it('缓存投影缺失时 fail-closed（通道与白名单关闭），不回落 permissive auth 默认', async () => {
    const redisMap = new Map<string, unknown>()
    const { service } = createService(redisMap)

    const email = await service.getAuthEmailConfig()
    expect(email).toEqual({
      authEnable: 0,
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    expect(email).not.toHaveProperty('adminSignup')
    const sms = await service.getAuthSmsConfig()
    expect(sms).toEqual({
      authEnable: 0,
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    expect(sms).not.toHaveProperty('adminSignup')

    await expect(service.getAuthOpaqueConfig()).resolves.toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    await expect(service.getAuthWechatConfig()).resolves.toEqual({
      authEnable: 0,
      newUserSignup: 0,
      loginLimit: 20,
      loginTtl: 60,
    })
    const oauthConfigs = await Promise.all([
      service.getAuthOAuthGoogleConfig(),
      service.getAuthOAuthGitHubConfig(),
      service.getAuthOAuthGiteeConfig(),
    ])
    for (const config of oauthConfigs) {
      expect(config).toEqual({ authEnable: 0, newUserSignup: 0 })
    }
    await expect(service.getOSWhiteList()).resolves.toEqual([])
    await expect(service.getBrowserWhiteList()).resolves.toEqual([])
    await expect(service.getFunctionalRole()).resolves.toMatchObject({
      scope: 'global',
      globalValue: 'switchable',
      localKey: 'roleMode',
    })
    await expect(service.getForceQuitConfig()).resolves.toMatchObject({
      updatePass: 'FORCE_IMMEDIATE_SIGNOUT',
      versionUpgrade: 'MANUAL_COUNTDOWN_MODAL',
    })
  })

  it('坏 JSON / 非字符串值 fail-closed（禁用通道），不把损坏值写进 memo', async () => {
    const redisMap = new Map([
      [
        WalnutAdminConstAppCacheKeys.APP_SETTING,
        {
          [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: 'not-json',
          [WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE]: 123,
          [WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE]: '{bad',
        },
      ],
    ])
    const { service } = createService(redisMap)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      await expect(service.getAuthEmailConfig()).resolves.toMatchObject({
        authEnable: 0,
        sendEnable: 0,
        newUserSignup: 0,
      })
      await expect(service.getAuthOpaqueConfig()).resolves.toEqual({
        authEnable: 0,
        register: 0,
        forget: 0,
        change: 0,
      })
      await expect(service.getAuthOAuthGoogleConfig()).resolves.toEqual({
        authEnable: 0,
        newUserSignup: 0,
      })
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('mergeAppSettings：按 key 原子合并保留其它 key、写后失效 memo 并广播', async () => {
    const redisMap = new Map<string, unknown>([
      [
        WalnutAdminConstAppCacheKeys.APP_SETTING,
        { 'app.functional.front': JSON.stringify({ fullScreen: '1' }) },
      ],
    ])
    const emit = vi.fn()
    const { service } = createService(redisMap, { emit })
    const first = await service.getAuthEmailConfig()
    expect(first.authEnable).toBe(0)

    await service.mergeAppSettings(
      {
        [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(
          fullEmail({ authEnable: 1 }),
        ),
      },
      { t: WalnutAdminConstAppCacheType.BUILT_IN },
    )

    const stored = await service.getAppSettings()
    expect(stored).toMatchObject({
      'app.functional.front': JSON.stringify({ fullScreen: '1' }),
      [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(fullEmail({ authEnable: 1 })),
    })
    expect(emit).toHaveBeenCalledWith('app.setting.changed', { keys: [] })
    const read = await service.getAuthEmailConfig()
    expect(read.authEnable).toBe(1)
  })

  it('mergeAppSettings：并发更新两个 key 都会保留（不会整表覆盖）', async () => {
    const redisMap = new Map<string, unknown>([
      [
        WalnutAdminConstAppCacheKeys.APP_SETTING,
        { 'app.functional.front': JSON.stringify({ a: 1 }) },
      ],
    ])
    const { service } = createService(redisMap)

    await Promise.all([
      service.mergeAppSettings(
        {
          [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(
            fullEmail({ authEnable: 1 }),
          ),
        },
        { t: WalnutAdminConstAppCacheType.BUILT_IN },
      ),
      service.mergeAppSettings(
        {
          [WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT]: JSON.stringify(
            fullWechat({ authEnable: 1 }),
          ),
        },
        { t: WalnutAdminConstAppCacheType.BUILT_IN },
      ),
    ])

    const stored = (await service.getAppSettings()) as Record<string, string>
    expect(stored['app.functional.front']).toBe(JSON.stringify({ a: 1 }))
    expect(JSON.parse(stored[WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]!)).toEqual(
      fullEmail({ authEnable: 1 }),
    )
    expect(JSON.parse(stored[WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT]!)).toEqual(
      fullWechat({ authEnable: 1 }),
    )
  })

  it('跨实例失效：A setAppSettings 发布 app.setting.changed，B 收到事件后清 memo 读到新值', async () => {
    const redisMap = new Map([
      [WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 0 })],
    ])
    const emitA = vi.fn()
    const busA = { emit: emitA }
    const { service: serviceA } = createService(redisMap, busA)
    const { service: serviceB } = createService(redisMap)

    // B 先温 memo 为旧值
    await expect(serviceB.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 0 })

    // A 写新值并发布事件（模拟本地 listener + 远端订阅转本地事件）
    await serviceA.setAppSettings(seedKey({ authEnable: 1 }), {
      t: WalnutAdminConstAppCacheType.BUILT_IN,
    })
    expect(emitA).toHaveBeenCalledWith('app.setting.changed', { keys: [] })
    // 远端收到同一事件
    serviceB.handleAppSettingChanged()

    await expect(serviceB.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 1 })
  })

  it('重连回调清 memo：总线断开期间漏掉的变更在重连后立即回源', async () => {
    const redisMap = new Map([
      [WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 0 })],
    ])
    let reconnectHandler: (() => void) | undefined
    const bus = {
      emit: vi.fn(),
      registerReconnectHandler: vi.fn((handler: () => void) => {
        reconnectHandler = handler
        return vi.fn()
      }),
    }
    const { service } = createService(redisMap, bus)
    service.onModuleInit()
    expect(bus.registerReconnectHandler).toHaveBeenCalledOnce()

    await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 0 })
    // 外部写入（例如 worker 预热 / 其他实例写）但事件在本实例断线期间丢失
    redisMap.set(WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 1 }))
    await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 0 })

    reconnectHandler?.()
    await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 1 })
    service.onModuleDestroy()
  })

  it('tTL 兜底：事件全部丢失时最长 APP_SETTINGS_MEMO_TTL_MS 后回源（不会长期陈旧）', async () => {
    const redisMap = new Map([
      [WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 0 })],
    ])
    let now = 1_700_000_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const { service, getSpy } = createService(redisMap)
      await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 0 })
      expect(getSpy).toHaveBeenCalledTimes(1)

      redisMap.set(WalnutAdminConstAppCacheKeys.APP_SETTING, seedKey({ authEnable: 1 }))
      // 窗口内仍走 memo（不会每条请求都打 Redis）
      await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 0 })
      expect(getSpy).toHaveBeenCalledTimes(1)

      now += APP_SETTINGS_MEMO_TTL_MS + 1
      await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 1 })
      expect(getSpy).toHaveBeenCalledTimes(2)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('监控台绕过 setAppSettings 直删：本地失效并广播跨实例失效事件', async () => {
    const redisMap = new Map<string, unknown>()
    const emit = vi.fn()
    const { service } = createService(redisMap, { emit })

    service.invalidateMemoForExternalCacheRemoval()

    expect(emit).toHaveBeenCalledWith('app.setting.changed', { keys: [] })
  })

  it('getSetting：缓存 key 缺失按 fail-closed 兜底且不触发 undefined JSON.parse 错误日志', async () => {
    const redisMap = new Map([[WalnutAdminConstAppCacheKeys.APP_SETTING, {}]])
    const { service } = createService(redisMap)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    try {
      await expect(service.getAuthOpaqueConfig()).resolves.toEqual({
        authEnable: 0,
        register: 0,
        forget: 0,
        change: 0,
      })
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('getSetting：合法 JSON 但形状非法（标量/数组/null/部分对象/字段类型错）→ failClosed 默认且不污染 memo', async () => {
    const failClosedEmail = fullEmail()
    const failClosedOpaque = { authEnable: 0, register: 0, forget: 0, change: 0 }
    const badValues: unknown[] = [
      123,
      'hello',
      true,
      [],
      null,
      { authEnable: 1 }, // 部分对象：缺字段
      { ...fullEmail({ authEnable: 1 }), authEnable: 'yes' }, // 字段类型错
      { ...fullEmail({ authEnable: 1 }), verifyTtl: {} },
      [fullEmail({ authEnable: 1 })],
    ]
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      for (const bad of badValues) {
        const redisMap = new Map([
          [
            WalnutAdminConstAppCacheKeys.APP_SETTING,
            {
              [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(bad),
              [WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE]: JSON.stringify(bad),
              [WalnutAdminConstAppSettingKeys.APP_GLOBAL_OS_WHITELIST]: JSON.stringify(bad),
            },
          ],
        ])
        const { service } = createService(redisMap)

        await expect(service.getAuthEmailConfig(), JSON.stringify(bad)).resolves.toEqual(
          failClosedEmail,
        )
        await expect(service.getAuthOpaqueConfig(), JSON.stringify(bad)).resolves.toEqual(
          failClosedOpaque,
        )
        await expect(service.getOSWhiteList(), JSON.stringify(bad)).resolves.toEqual([])
      }

      // 部分对象修复为完整合法形状后可正常读取（坏值未写入 memo）
      const redisMap = new Map([
        [
          WalnutAdminConstAppCacheKeys.APP_SETTING,
          {
            [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify({ authEnable: 1 }),
          },
        ],
      ])
      const { service } = createService(redisMap)
      await expect(service.getAuthEmailConfig()).resolves.toEqual(failClosedEmail)
      await service.setAppSettings(
        {
          [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(
            fullEmail({ authEnable: 1 }),
          ),
        },
        { t: WalnutAdminConstAppCacheType.BUILT_IN },
      )
      await expect(service.getAuthEmailConfig()).resolves.toMatchObject({ authEnable: 1 })

      // 历史可选字段 dailyLimit 缺失：按 failClosed 默认 0 补齐（不算坏形状）
      const legacyEmail = fullEmail({ authEnable: 1 })
      delete (legacyEmail as Record<string, unknown>).dailyLimit
      const legacyMap = new Map([
        [
          WalnutAdminConstAppCacheKeys.APP_SETTING,
          { [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(legacyEmail) },
        ],
      ])
      const legacyService = createService(legacyMap).service
      await expect(legacyService.getAuthEmailConfig()).resolves.toEqual({
        ...fullEmail({ authEnable: 1 }),
        dailyLimit: 0,
      })
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('applyFailClosedProjection：写入失败时本地 overlay 立即 fail-closed，并广播带 failClosed 的失效事件', async () => {
    const opaqueEnabled = {
      authEnable: 1,
      register: 1,
      forget: 1,
      change: 1,
    }
    const opaqueFailClosed = { authEnable: 0, register: 0, forget: 0, change: 0 }
    const redisMap = new Map<string, unknown>([
      [
        WalnutAdminConstAppCacheKeys.APP_SETTING,
        {
          [WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE]: JSON.stringify(opaqueEnabled),
          'app.functional.front': JSON.stringify({ fullScreen: 1, search: 0, dark: 0, locale: 0 }),
        },
      ],
    ])
    const emit = vi.fn()
    let failWrites = true
    const getSpy = vi.fn(async (key: string) => redisMap.get(key) ?? null)
    const setSpy = vi.fn(async (key: string, value: unknown) => {
      if (failWrites) throw new Error('redis write failed')
      redisMap.set(key, value)
    })
    const cacheService = { get: getSpy, set: setSpy } as unknown as ConstructorParameters<
      typeof AppTechCacheAppSettingsService
    >[0]
    const service = new AppTechCacheAppSettingsService(cacheService, { emit } as never)

    await expect(service.getAuthOpaqueConfig()).resolves.toEqual(opaqueEnabled)

    // 模拟投影重试耗尽：Redis 写失败但读可用（旧宽松值仍在）
    const persisted = await service.applyFailClosedProjection(
      WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
      opaqueFailClosed,
    )
    expect(persisted).toBe(false)
    await expect(service.getAuthOpaqueConfig()).resolves.toEqual(opaqueFailClosed)

    const snapshot = await service.getAppSettings()
    expect(JSON.parse((snapshot as Record<string, string>)['app.auth.opaque']!)).toEqual(
      opaqueFailClosed,
    )
    expect(emit).toHaveBeenLastCalledWith('app.setting.changed', {
      keys: ['app.auth.opaque'],
      failClosed: { 'app.auth.opaque': opaqueFailClosed },
    })

    // 其他实例收到失效事件（带 failClosed overlay）同样 fail-closed 且保留其它 key
    const remoteEmit = vi.fn()
    const remote = createService(new Map([...redisMap.entries()]), { emit: remoteEmit }).service
    await expect(remote.getAuthOpaqueConfig()).resolves.toEqual(opaqueEnabled)
    remote.handleAppSettingChanged({
      keys: ['app.auth.opaque'],
      failClosed: { 'app.auth.opaque': opaqueFailClosed },
    })
    await expect(remote.getAuthOpaqueConfig()).resolves.toEqual(opaqueFailClosed)

    // 后续正常写路径成功（merge）清除 overlay，读取新值
    failWrites = false
    await service.mergeAppSettings(
      {
        [WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE]: JSON.stringify(opaqueEnabled),
      },
      { t: WalnutAdminConstAppCacheType.BUILT_IN },
    )
    await expect(service.getAuthOpaqueConfig()).resolves.toEqual(opaqueEnabled)
  })

  it('applyFailClosedProjection：直接 fallback 写回成功时 Redis 也更新为 failClosed', async () => {
    const opaqueEnabled = { authEnable: 1, register: 1, forget: 1, change: 1 }
    const opaqueFailClosed = { authEnable: 0, register: 0, forget: 0, change: 0 }
    const redisMap = new Map<string, unknown>([
      [
        WalnutAdminConstAppCacheKeys.APP_SETTING,
        { [WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE]: JSON.stringify(opaqueEnabled) },
      ],
    ])
    const { service } = createService(redisMap)
    await expect(
      service.applyFailClosedProjection(
        WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
        opaqueFailClosed,
      ),
    ).resolves.toBe(true)
    const stored = redisMap.get(WalnutAdminConstAppCacheKeys.APP_SETTING) as Record<string, string>
    expect(JSON.parse(stored['app.auth.opaque']!)).toEqual(opaqueFailClosed)
    await expect(service.getAuthOpaqueConfig()).resolves.toEqual(opaqueFailClosed)
  })

  it('runWithProjectionLock：使用共享分布式锁键、串行执行且支持可重入嵌套', async () => {
    const lockOwner = new Map<string, string>()
    const setIfAbsent = vi.fn(async (key: string, token: unknown) => {
      if (lockOwner.has(key)) return false
      lockOwner.set(key, String(token))
      return true
    })
    const deleteIfValue = vi.fn(async (key: string, token: string) => {
      if (lockOwner.get(key) !== token) return false
      lockOwner.delete(key)
      return true
    })
    const cacheService = {
      get: vi.fn(async () => null),
      set: vi.fn(async () => undefined),
      setIfAbsent,
      deleteIfValue,
    } as unknown as ConstructorParameters<typeof AppTechCacheAppSettingsService>[0]
    const service = new AppTechCacheAppSettingsService(cacheService)

    let active = 0
    let maxActive = 0
    const order: string[] = []
    const task = async (name: string, delay = 5) =>
      service.runWithProjectionLock(async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        order.push(`${name}:start`)
        await new Promise((resolve) => setTimeout(resolve, delay))
        order.push(`${name}:end`)
        active -= 1
        return name
      })

    await expect(Promise.all([task('a'), task('b')])).resolves.toEqual(['a', 'b'])
    expect(maxActive).toBe(1)
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end'])
    expect(setIfAbsent).toHaveBeenCalledTimes(2)
    expect(setIfAbsent.mock.calls[0]?.[0]).toBe('APP_SETTING:PROJECTION_LOCK')
    expect(deleteIfValue).toHaveBeenCalledTimes(2)
    expect(lockOwner.size).toBe(0)

    // 可重入：同一调用链内嵌套不再抢锁/死锁
    setIfAbsent.mockClear()
    await expect(
      service.runWithProjectionLock(async () =>
        service.runWithProjectionLock(async () => 'nested'),
      ),
    ).resolves.toBe('nested')
    expect(setIfAbsent).toHaveBeenCalledTimes(1)
    expect(lockOwner.size).toBe(0)
  })
})
