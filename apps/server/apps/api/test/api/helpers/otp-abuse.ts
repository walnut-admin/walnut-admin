import type { INestApplication } from '@nestjs/common'
import { AppTechRedisService } from '@walnut-server/cache'

import { walnutCachePrefix } from './api-client'

/**
 * 测试隔离：清掉本轮前缀下 OTP 发送 IP / 设备配额键（`AUTH:OTP:SEND:IP:*` / `DEV:*`）。
 * 集成测试共享 supertest 源 IP 与 run 前缀，跨 spec 累加会撞统一限流 20/600s → 42901；
 * 只清这两维（冷却 / 标识 / 失败锁 / 日预算由用例自管），不改生产逻辑，SCAN+DEL 当前前缀。
 * `app` 可为 `createApiApp` / `createIntegrationApp` 返回的应用（OTP send 走真实 Redis）。
 */
export async function clearOtpSendQuota(app: INestApplication): Promise<void> {
  const redis = app.get(AppTechRedisService).getClient()
  const prefix = walnutCachePrefix()

  for (const dimension of ['IP', 'DEV'] as const) {
    const keys: string[] = []
    const pattern = `${prefix}_AUTH:OTP:SEND:${dimension}:*`

    for await (const batch of redis.scanIterator({ MATCH: pattern, COUNT: 200 })) {
      // node-redis v5 的 scanIterator 按批产出（类型上可能是 string[] 或 string）
      const list = Array.isArray(batch) ? batch : [batch]
      keys.push(...list.filter((key) => key !== ''))
    }

    if (keys.length > 0) {
      await redis.del(keys)
    }
  }
}
