import type { NestExpressApplication } from '@nestjs/platform-express'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { Logger } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstMigratedAppSettingKeys } from '@walnut-server/const/app/policy-setting'
import { createClient } from 'redis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { integrationRunIdentity } from '../../../integration/helpers/integration.const'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * AU-25 / OBS-01：真实隔离 PG/Redis 冷缓存首次启动（bootstrap 预热开启）：
 * 删除 `APP:SETTING` 后完整装配 AppModule，断言 Logger 无 `[AppSettings]` cache-missing /
 * `"undefined" is not valid JSON`，且预热后迁移键投影完整、getter 读取无告警。
 */
function readEnvLocalValue(key: string): string {
  const path = resolve(process.cwd(), 'env-local', '.env.development')
  const line = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .find((item) => item.startsWith(`${key}=`))
  if (line === undefined) {
    throw new Error(`[fresh-startup] missing ${key} in env-local/.env.development`)
  }
  return line.slice(key.length + 1).trim()
}

describe('fresh startup：冷缓存 + bootstrap 预热无 settings 告警（真实隔离 PG/Redis）', () => {
  let app: NestExpressApplication
  let loggerWarnings: string[] = []
  let loggerErrors: string[] = []

  beforeAll(async () => {
    const identity = integrationRunIdentity()
    const redis = createClient({
      socket: {
        host: readEnvLocalValue('APP_REDIS_HOST'),
        port: Number.parseInt(readEnvLocalValue('APP_REDIS_PORT'), 10),
      },
      password: readEnvLocalValue('APP_REDIS_PASS'),
      database: identity.redisDbIndex,
    })
    redis.on('error', () => undefined)
    await redis.connect()
    try {
      await redis.del(`${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.APP_SETTING}`)
    } finally {
      await redis.quit()
    }

    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      app = await createApiApp()
      loggerWarnings = warnSpy.mock.calls
        .flat()
        .map((arg) => String(arg))
        .join('\n')
        .split('\n')
      loggerErrors = errorSpy.mock.calls
        .flat()
        .map((arg) => String(arg))
        .join('\n')
        .split('\n')
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  afterAll(async () => {
    await app?.close()
  })

  it('启动期无 settings cache 缺失告警 / undefined JSON.parse 错误', () => {
    const relevantWarnings = loggerWarnings.filter((line) => line.includes('[AppSettings]'))
    const relevantErrors = loggerErrors.filter(
      (line) => line.includes('[AppSettings]') || line.includes('"undefined" is not valid JSON'),
    )
    expect(relevantWarnings).toEqual([])
    expect(relevantErrors).toEqual([])
  })

  it('bootstrap 预热已写入完整迁移键投影，后续 getter 读取不产生告警', async () => {
    const cacheSettings = app.get(AppTechCacheAppSettingsService)
    const cached = await cacheSettings.getAppSettings()
    expect(cached).not.toBeNull()
    for (const key of WalnutAdminConstMigratedAppSettingKeys) {
      expect((cached as Record<string, unknown>)[key], key).toBeTypeOf('string')
    }

    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      await cacheSettings.getAuthEmailConfig()
      await cacheSettings.getAuthOpaqueConfig()
      await cacheSettings.getAuthWechatConfig()
      await cacheSettings.getOSWhiteList()
      const warnings = warnSpy.mock.calls.flat().map(String).join('\n')
      const errors = errorSpy.mock.calls.flat().map(String).join('\n')
      expect(warnings).not.toContain('[AppSettings]')
      expect(errors).not.toContain('[AppSettings]')
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })
})
