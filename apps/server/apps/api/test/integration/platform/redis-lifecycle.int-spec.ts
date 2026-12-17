import type { INestApplication } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AppTechRedisService } from '@walnut-server/cache'
import { AuthEventBusService } from '@walnut-server/observability'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp } from '../helpers/create-integration-app'

/**
 * Redis 客户端 / 事件总线真实连接生命周期（真实 Redis，隔离逻辑库 1~15）：
 * - AppTechRedisService 连接、命令、停机关闭（真实客户端 quit/destroy 路径）；
 * - AuthEventBusService start → stop → start 幂等重启（publisher/subscriber 双连接）。
 * 只使用本轮集成逻辑库 + 唯一键；不触碰 DB0 / 不 FLUSH。
 */

describe('Redis 生命周期（真实 Redis，隔离逻辑库）', () => {
  let app: INestApplication
  let config: ConfigService

  beforeAll(async () => {
    app = await createIntegrationApp()
    config = app.get(ConfigService)
  })

  afterAll(async () => {
    if (app !== undefined) {
      await app.close()
    }
  })

  it('AppTechRedisService：连接 / 读写 / 有界停机', async () => {
    const db = config.get<number>('app.redis.db')
    expect(db).toBeGreaterThanOrEqual(1)
    expect(db).toBeLessThanOrEqual(15)

    const service = new AppTechRedisService(config)
    await service.onModuleInit()

    try {
      const client = service.getClient()
      expect(await client.ping()).toBe('PONG')

      const key = `WALNUT_CACHE_IT:redis-lifecycle:${randomUUID()}`
      await client.setEx(key, 30, 'ok')
      expect(await client.get(key)).toBe('ok')
      await client.del(key)
    } finally {
      await service.onModuleDestroy()
    }

    expect(service.getClient().isOpen).toBe(false)
  })

  it('AuthEventBusService：真实 Redis start → stop → start 可重复', async () => {
    const bus = new AuthEventBusService(config)
    try {
      await bus.start()
      expect(bus.isUp()).toBe(true)

      await bus.stop()
      expect(bus.isUp()).toBe(false)

      await bus.start()
      expect(bus.isUp()).toBe(true)
    } finally {
      await bus.stop()
    }
    expect(bus.isUp()).toBe(false)
  })
})
