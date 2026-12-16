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

function seedKey(value: unknown) {
  return { [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(value) }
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

  it('缓存投影缺失时回退默认值与旧 seed 语义一致（通道默认开、匿名注册关），且不声明已废弃的 adminSignup', async () => {
    const redisMap = new Map<string, unknown>()
    const { service } = createService(redisMap)

    const email = await service.getAuthEmailConfig()
    expect(email).toEqual({
      authEnable: 1,
      sendEnable: 1,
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
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    })
    expect(sms).not.toHaveProperty('adminSignup')

    await expect(service.getAuthOpaqueConfig()).resolves.toEqual({
      authEnable: 1,
      register: 1,
      forget: 1,
      change: 1,
    })
    const oauthConfigs = await Promise.all([
      service.getAuthOAuthGoogleConfig(),
      service.getAuthOAuthGitHubConfig(),
      service.getAuthOAuthGiteeConfig(),
    ])
    for (const config of oauthConfigs) {
      expect(config).toEqual({ authEnable: 1, newUserSignup: 0 })
    }
    await expect(service.getOSWhiteList()).resolves.toContain('Ubuntu')
    await expect(service.getForceQuitConfig()).resolves.toMatchObject({
      updatePass: 'FORCE_IMMEDIATE_SIGNOUT',
      versionUpgrade: 'MANUAL_COUNTDOWN_MODAL',
    })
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

  it('getSetting：缓存 key 缺失按默认值兜底且不触发 undefined JSON.parse 错误日志', async () => {
    const redisMap = new Map([[WalnutAdminConstAppCacheKeys.APP_SETTING, {}]])
    const { service } = createService(redisMap)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    try {
      await expect(service.getAuthOpaqueConfig()).resolves.toEqual({
        authEnable: 1,
        register: 1,
        forget: 1,
        change: 1,
      })
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })
})
