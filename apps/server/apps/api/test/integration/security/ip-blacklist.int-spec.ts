import type { INestApplication } from '@nestjs/common'
import type { WalnutLockService } from '@walnut-server/lock'
import { HttpService } from '@nestjs/axios'
import { ConfigService } from '@nestjs/config'
import { AppSettingRepositoryService } from '@walnut-server/app-domain'
import { AppTechCacheAppSettingsService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { SharedIpService } from '@walnut-server/ip'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIntegrationApp } from '../helpers/create-integration-app'

/**
 * 永久 IP 黑名单并发收敛（真实 PG + Redis 分布式锁）：
 * 1. 两个服务实例并发添加不同 IP：锁内重读当前权威列表再合并，两个 IP 都保留（不丢更新）；
 * 2. 重复添加同一 IP 无写放大（不新增 revision / projection 刷新）；
 * 3. 移除成功且幂等（重复移除不写）；guard 判定随权威值更新。
 * 所有键/数据均为本轮唯一；不执行 FLUSHDB / FLUSHALL。
 */

const BLACKLIST_KEY = WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST

describe('永久 IP 黑名单并发与幂等（真实 PG + Redis）', () => {
  let app: INestApplication
  let repo: AppSettingRepositoryService
  let serviceA: SharedIpService
  let serviceB: SharedIpService
  const touched: string[] = []
  let ipSequence = 0

  function uniqueIp(): string {
    // TEST-NET-3 文档段 + 递增末段：本轮集成库独立，避免与既有数据/并行 run 冲突
    ipSequence += 1
    return `203.0.113.${200 + (ipSequence % 50)}`
  }

  async function readBlacklist(): Promise<string[]> {
    const value = await repo.findAppSettingByKey<string[]>(BLACKLIST_KEY)
    return Array.isArray(value) ? value : []
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    repo = app.get(AppSettingRepositoryService)
    const lockService = app.get<WalnutLockService>(WALNUT_ADMIN_LOCK)
    // A 用容器装配（验证 WALNUT_ADMIN_LOCK 真实注入），B 模拟另一实例共用锁
    serviceA = app.get(SharedIpService)
    serviceB = new SharedIpService(
      app.get(ConfigService),
      app.get(HttpService),
      app.get(AppTechRedisService),
      app.get(AppTechCacheAppSettingsService),
      repo,
      lockService,
    )
  })

  afterAll(async () => {
    for (const ip of touched) {
      await serviceA.removeFromPermanentBlackList(ip).catch(() => undefined)
    }
    await app.close()
  })

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('并发添加 6 个不同 IP：全部保留且无重复（读-改-写串行化）', async () => {
    const base = await readBlacklist()
    const ips = Array.from({ length: 6 }, () => uniqueIp())
    touched.push(...ips)
    // 先确保测试 IP 不在基线里
    for (const ip of ips) await serviceA.removeFromPermanentBlackList(ip)

    await Promise.all(
      ips.map(async (ip, index) => {
        await (index % 2 === 0 ? serviceA : serviceB).addToPermanentBlackList(ip)
      }),
    )

    const after = await readBlacklist()
    for (const ip of ips) {
      expect(after.filter((item) => item === ip)).toHaveLength(1)
    }
    expect(after.length).toBeGreaterThanOrEqual(base.length + ips.length)
    // 测试 IP 段内无重复项
    const testEntries = after.filter((item) => item.startsWith('203.0.113.'))
    expect(new Set(testEntries).size).toBe(testEntries.length)
  })

  it('重复添加同一 IP：不重复写入，也不触发 update（无 revision/projection 放大）', async () => {
    const ip = uniqueIp()
    touched.push(ip)
    await serviceA.removeFromPermanentBlackList(ip)
    await serviceA.addToPermanentBlackList(ip)

    const updateSpy = vi.spyOn(repo, 'updateAppSettingByKey')
    await serviceB.addToPermanentBlackList(ip)

    expect(updateSpy).not.toHaveBeenCalled()
    const list = await readBlacklist()
    expect(list.filter((item) => item === ip)).toHaveLength(1)
  })

  it('移除 IP：生效且幂等（缺失时不再写）；guard 判定随权威值更新', async () => {
    const ip = uniqueIp()
    touched.push(ip)
    await serviceA.addToPermanentBlackList(ip)
    await expect(serviceB.isIpBlacklisted(ip)).resolves.toBe(true)

    await serviceB.removeFromPermanentBlackList(ip)
    await expect(serviceA.isIpBlacklisted(ip)).resolves.toBe(false)

    const updateSpy = vi.spyOn(repo, 'updateAppSettingByKey')
    await serviceA.removeFromPermanentBlackList(ip)
    expect(updateSpy).not.toHaveBeenCalled()
    const list = await readBlacklist()
    expect(list).not.toContain(ip)
  })
})
