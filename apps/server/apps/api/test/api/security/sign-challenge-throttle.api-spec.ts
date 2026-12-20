import type { NestExpressApplication } from '@nestjs/platform-express'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import { generateClientRsaKeyPair } from '../helpers/sign-handshake'

/**
 * SEC-5：`POST /security/sign/challenge` 前置限流（`SecuritySignSettingService`：20 次 / 60s / IP）。
 * 机制：`@WalnutAdminDecoratorThrottle` + 全局 `WalnutAdminGuardThrottler`（tracker = `req.realIp`，
 * 共享 Redis；键含 Controller-Handler，独立于 device / cap 的 4/60s 桶）。类级 SignFree → Sign 放行，
 * Throttler 仍在 handler（RSA-OAEP + Redis 写 challenge）前生效。
 * 独立文件：本文件打满 challenge 桶 60s；`createApiApp` 引导时清空本 run 限流键，spec 间隔离。
 * 计数：`WalnutApiClient.create` 已用 1 次；再连发 19 次（第 2-20 次）全 20000（正常 + 重试不误伤），
 * 第 21 次 → 42900 + Retry-After。失败请求也计数（Throttler 在 DTO / handler 之前）。
 */
describe('sec-5：Throttle —— sign/challenge 20 次/60s per realIp（共享 Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  const rsa = generateClientRsaKeyPair()

  async function challenge() {
    return api.unsigned('POST', api.apiPath('/security/sign/challenge'), {
      rsaPubKey: rsa.publicKeyPem,
      force: false,
    })
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app) // 引导期 challenge = 配额 1/20
  })

  afterAll(async () => {
    if (api !== undefined) {
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(api.deviceId)
    }
    await app?.close()
  })

  it('第 2-20 次连发（含重复领取 / 重试）→ 20000；X-RateLimit-Limit=20 且 Remaining 递减到 0', async () => {
    // 引导期 WalnutApiClient.create 已消耗 1 次 → 第 2 次请求后 Remaining=18，逐次递减到第 20 次为 0。
    let previousRemaining = 19
    for (let i = 0; i < 19; i++) {
      const res = await challenge()
      expect(res.status, `challenge #${i + 2} HTTP`).toBe(200)
      expect(bodyOf(res).code, `challenge #${i + 2}`).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
      const data = bodyOf<{ challengeId: string; challenge: string }>(res).data
      expect(typeof data.challengeId).toBe('string')
      expect(typeof data.challenge).toBe('string')

      // 动态配置真生效：Limit 来自 SecuritySignSettingService（不是全局默认 10/60 之类）。
      expect(Number(res.headers['x-ratelimit-limit'])).toBe(20)
      const remaining = Number(res.headers['x-ratelimit-remaining'])
      expect(Number.isFinite(remaining), 'X-RateLimit-Remaining').toBe(true)
      expect(remaining, `remaining after #${i + 2}`).toBe(previousRemaining - 1)
      previousRemaining = remaining
    }
    // 第 20 次（引导 1 + 连发 19）刚好用尽配额。
    expect(previousRemaining).toBe(0)
  })

  it('第 21 次 → 42900（HTTP 200 壳）+ Retry-After 反映动态 blockDuration（60s）', async () => {
    const res = await challenge()
    expect(res.status).toBe(200)
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS)
    // 动态 ttl 60s 同步为 blockDuration：Retry-After 应接近 60（断言 ≥30 区分旧的全局 10s 窗口）。
    const retryAfter = Number(res.headers['retry-after'])
    expect(Number.isFinite(retryAfter)).toBe(true)
    expect(retryAfter).toBeGreaterThanOrEqual(30)
  })
})
