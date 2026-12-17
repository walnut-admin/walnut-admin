import type { NestExpressApplication } from '@nestjs/platform-express'
import {
  AppTechCacheAppSettingsService,
  AppTechRedisService,
  getWalnutAdminCacheKey,
} from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createApiApp } from '../../api/helpers/create-api-app'

/**
 * mergeAppSettings 真实 Redis Lua 行为（隔离逻辑库 + 本轮键前缀）：
 * - 既有键在未传 opt.ttl 时用 KEEPTTL 保留原 TTL；
 * - opt.ttl > 0 时应用新的 EX TTL（既有键与 fresh 键均生效）；
 * - fresh 键无 ttl 时保持永久键；
 * 只操作 APP:SETTING 单键，前后快照原值与 TTL 并精确恢复（不执行 FLUSHDB/FLUSHALL）。
 */
describe('APP:SETTING mergeAppSettings：真实 Redis Lua 的 TTL / opt 语义', () => {
  let app: NestExpressApplication
  let settings: AppTechCacheAppSettingsService
  let redis: ReturnType<AppTechRedisService['getClient']>
  let fullKey: string
  let baselineRaw: string | null
  let baselinePttl: number

  const opaqueEnabled = {
    authEnable: 1,
    register: 1,
    forget: 1,
    change: 1,
  }

  async function restoreBaseline(): Promise<void> {
    if (baselineRaw === null) {
      await redis.del(fullKey)
    } else {
      await redis.set(fullKey, baselineRaw)
      if (baselinePttl > 0) await redis.pExpire(fullKey, baselinePttl)
    }
    settings.handleAppSettingChanged()
  }

  beforeAll(async () => {
    app = await createApiApp()
    settings = app.get(AppTechCacheAppSettingsService)
    redis = app.get(AppTechRedisService).getClient()
    fullKey = getWalnutAdminCacheKey(WalnutAdminConstAppCacheKeys.APP_SETTING)
    baselineRaw = await redis.get(fullKey)
    baselinePttl = await redis.pTTL(fullKey)
  })

  afterEach(async () => {
    await restoreBaseline()
  })

  afterAll(async () => {
    await restoreBaseline().catch(() => undefined)
    await app?.close()
  })

  it('既有键：未传 opt.ttl 时保留原 Redis TTL；opt.ttl>0 时应用新 TTL', async () => {
    const key = WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE
    await settings.setAppSettings(
      { [key]: JSON.stringify(opaqueEnabled) },
      { t: WalnutAdminConstAppCacheType.BUILT_IN, ttl: 120 },
    )
    const ttlAfterSet = await redis.pTTL(fullKey)
    expect(ttlAfterSet).toBeGreaterThan(100_000)
    expect(ttlAfterSet).toBeLessThanOrEqual(120_000)

    // 合并新 key 但不传 ttl：不得把既有键的 TTL 清成永久
    await settings.mergeAppSettings(
      {
        [key]: JSON.stringify({ authEnable: 0, register: 0, forget: 0, change: 0 }),
        [WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT]: JSON.stringify({
          fullScreen: 1,
          search: 0,
          dark: 0,
          locale: 0,
        }),
      },
      { t: WalnutAdminConstAppCacheType.BUILT_IN },
    )
    const ttlAfterMerge = await redis.pTTL(fullKey)
    expect(ttlAfterMerge).toBeGreaterThan(100_000)
    expect(ttlAfterMerge).toBeLessThanOrEqual(120_000)

    const merged = (await settings.getAppSettings()) as Record<string, string>
    expect(JSON.parse(merged[key]!)).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    expect(JSON.parse(merged[WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT]!)).toEqual({
      fullScreen: 1,
      search: 0,
      dark: 0,
      locale: 0,
    })

    // 显式 opt.ttl：应用新 TTL（30s）并更新包装元数据
    await settings.mergeAppSettings(
      { [key]: JSON.stringify(opaqueEnabled) },
      { t: WalnutAdminConstAppCacheType.BUILT_IN, ttl: 30 },
    )
    const ttlAfterNew = await redis.pTTL(fullKey)
    expect(ttlAfterNew).toBeGreaterThan(20_000)
    expect(ttlAfterNew).toBeLessThanOrEqual(30_000)
    const wrapper = JSON.parse((await redis.get(fullKey))!) as {
      ttl?: number
      v: Record<string, string>
    }
    expect(wrapper.ttl).toBe(30)
    expect(JSON.parse(wrapper.v[key]!)).toEqual(opaqueEnabled)
  })

  it('fresh 键：opt.ttl>0 应用 EX TTL；无 ttl 保持无过期', async () => {
    const key = WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE
    await redis.del(fullKey)

    await settings.mergeAppSettings(
      { [key]: JSON.stringify(opaqueEnabled) },
      { t: WalnutAdminConstAppCacheType.BUILT_IN, ttl: 45 },
    )
    const freshTtl = await redis.pTTL(fullKey)
    expect(freshTtl).toBeGreaterThan(30_000)
    expect(freshTtl).toBeLessThanOrEqual(45_000)
    const freshWrapper = JSON.parse((await redis.get(fullKey))!) as {
      ttl?: number
      v: Record<string, string>
    }
    expect(freshWrapper.ttl).toBe(45)
    expect(JSON.parse(freshWrapper.v[key]!)).toEqual(opaqueEnabled)

    await redis.del(fullKey)
    await settings.mergeAppSettings(
      { [key]: JSON.stringify(opaqueEnabled) },
      { t: WalnutAdminConstAppCacheType.BUILT_IN },
    )
    expect(await redis.pTTL(fullKey)).toBe(-1)
    expect(fullKey).toContain('APP:SETTING')
  })
})
