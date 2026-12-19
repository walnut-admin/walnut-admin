import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppTechCacheAppSettingsService, AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'

/**
 * functional guard（`WalnutAdminGuardFunctional` / OtpFunctionalGuard 等）读的是 Redis 里的 `WALNUT_CACHE_APP:SETTING`（{ settingKey → settingValue } 整对象）——缓存缺失时放行（缺省功能全开），有键且 `+value !== 1` 时抛 EndPointUnavailable（50300）。
 * 集成库 migrations 只建结构不落数据，`app_setting` 空表 → 默认现场是「缓存缺失或空对象 = 功能全开」，因此「关闭态」用例必须显式种缓存。
 * `overrideAppSettings` 返回还原函数：把改动前的原值（可能是 null）原样写回，供 afterEach/afterAll 调用 —— 不碰 app_setting 表，只动缓存，跨轮零残留。
 * 迁移到 Policy Center 的键（app.auth.* / app.global.* / app.functional.role）仍可经本 helper 覆盖：
 * 消费方与 PolicyCenterService 的 legacy 回读都读 APP:SETTING 缓存；需要验证权威写 / revision 的
 * 用例应改用 PolicyCenterService.updateFamilyValue* 而非缓存直写。
 */

/** 读取当前 APP:SETTING 缓存原值（缺失时为 null） */
export async function readAppSettingsCache(
  app: NestExpressApplication,
): Promise<Record<string, string> | null> {
  return app.get(AppTechCacheAppSettingsService).getAppSettings() ?? null
}

/**
 * 合并改写 APP:SETTING 缓存（浅合并到当前值上），返回异步还原函数。
 * 写入选项与 `extractAppSettingIntoCache` 同款（BUILT_IN 类型、无 TTL —— 与生产
 * extract 路径逐字对齐，guard 读到的一定是同一条通道的数据）。
 */
export async function overrideAppSettings(
  app: NestExpressApplication,
  patch: Record<string, string>,
): Promise<() => Promise<void>> {
  const service = app.get(AppTechCacheAppSettingsService)
  const original = await service.getAppSettings()

  const merged = { ...((original ?? {}) as Record<string, string>), ...patch }
  await service.setAppSettings(merged, { t: WalnutAdminConstAppCacheType.BUILT_IN })

  return async () => {
    if (original === null) {
      // 原现场缓存缺失：删键回到缺失态（AppTechCacheService.del 自带 WALNUT_CACHE_ 前缀）。
      // L3：这里是绕过 setAppSettings 的直删通道，必须同步失效 appSettings 的进程内
      // memo，否则本进程后续 getAppSettings 会读到 restore 前的旧映射（guard 误关功能）
      await app.get(AppTechCacheService).del(WalnutAdminConstAppCacheKeys.APP_SETTING)
      app.get(AppTechCacheAppSettingsService).invalidateMemoForExternalCacheRemoval()
    } else {
      await service.setAppSettings(original, { t: WalnutAdminConstAppCacheType.BUILT_IN })
    }
  }
}
