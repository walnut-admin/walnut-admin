import type { WalnutLockService } from '../lock.port'
import process from 'node:process'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { createClient } from 'redis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppTechLockModule } from '../lock.module'
import { WALNUT_ADMIN_LOCK } from '../lock.port'

/* eslint-disable turbo/no-undeclared-env-vars -- 真实 Redis 回归由外部 env 显式开启，默认 skip；不进构建产物 */
/**
 * F2 真实 Redis 行为验证（默认 skip；`WALNUT_LOCK_REDIS_TEST=1` + `APP_REDIS_*` 时跑）。
 * murlock 的 `ignoreUnlockFail` / `autoExtend` 是 Lua 行为（`unlock.lua` 返回 0、watchdog `extend.lua`
 * 续期），mock 只能断言入参，断言不了「锁过期后 unlock 失败是否仍让成功结果失败」「长临界区是否仍互斥」。
 * 隔离：逻辑库 `WALNUT_LOCK_REDIS_DB`（默认 15）+ 本轮唯一 key 前缀；只清理自己的 key，**不 FLUSHDB**、
 * 不触碰 dev 缓存（DB 0）。运行方式见移动端缺陷回归报告（verification-artifacts 下 mobile-defects-round2.md）。
 */
const ENABLED = process.env.WALNUT_LOCK_REDIS_TEST === '1'
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const KEY_PREFIX = `APP:MURLOCK:WALNUT_LOCK_REDIS_SPEC:${RUN_ID}`
const REDIS_DB = Number.parseInt(process.env.WALNUT_LOCK_REDIS_DB ?? '15', 10)
const REDIS_HOST = process.env.APP_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number.parseInt(process.env.APP_REDIS_PORT ?? '6379', 10)
const REDIS_PASS = process.env.APP_REDIS_PASS

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

describe.skipIf(!ENABLED)('murlock 真实 Redis 行为 · F2', () => {
  let lock: WalnutLockService
  let inspect: ReturnType<typeof createClient>
  let moduleRef: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>>

  beforeAll(async () => {
    inspect = createClient({
      url: `redis://${REDIS_HOST}:${REDIS_PORT}`,
      password: REDIS_PASS,
      database: REDIS_DB,
    })
    inspect.on('error', () => undefined)
    await inspect.connect()

    // 与 lock.module.ts 同源：注入的 ConfigService 提供 app.redis.*（真实 Nest ConfigModule 由 AppModule 全局加载）
    const config = new ConfigService({
      app: {
        redis: { host: REDIS_HOST, port: REDIS_PORT, pass: REDIS_PASS, db: REDIS_DB },
      },
    })
    moduleRef = await Test.createTestingModule({ imports: [AppTechLockModule] })
      .overrideProvider(ConfigService)
      .useValue(config)
      .compile()
    await moduleRef.init()
    lock = moduleRef.get(WALNUT_ADMIN_LOCK)
  })

  afterAll(async () => {
    // 只清理本轮前缀的 key（SCAN + UNLINK），不 FLUSHDB
    try {
      let cursor = '0'
      do {
        const page = await inspect.scan(cursor, { MATCH: `${KEY_PREFIX}:*`, COUNT: 100 })
        cursor = String(page.cursor)
        for (const key of page.keys) {
          await inspect.unlink(key)
        }
      } while (cursor !== '0')
    } finally {
      await moduleRef?.close().catch(() => undefined)
      await inspect?.quit().catch(() => undefined)
    }
  })

  it('临界区耗时超过短 TTL：watchdog 续期使调用完成，且同 key 并发仍严格串行（互斥未丢失）', async () => {
    const key = `${KEY_PREFIX}:extend`
    const ttlMs = 120
    const holdMs = 450
    let active = 0
    let maxActive = 0
    const order: string[] = []

    const first = lock.runWithLock(key, ttlMs, async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      order.push('first:start')
      await sleep(holdMs)
      order.push('first:end')
      active -= 1
      return 'first-result'
    })
    // 让 first 先拿到锁
    await sleep(40)
    const second = lock.runWithLock(key, ttlMs, async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      order.push('second:start')
      await sleep(30)
      order.push('second:end')
      active -= 1
      return 'second-result'
    })

    await expect(Promise.all([first, second])).resolves.toEqual(['first-result', 'second-result'])
    expect(maxActive).toBe(1)
    expect(order.indexOf('second:start')).toBeGreaterThan(order.indexOf('first:end') - 1)
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end'])
    // 释放后锁键应已删除（unlock 正常返回 1 的路径）
    expect(await inspect.exists(key)).toBe(0)
  }, 20_000)

  it('锁提前丢失（模拟 TTL 过期/被删）→ unlock 返回 0，不把已成功的临界区结果变成异常', async () => {
    const key = `${KEY_PREFIX}:unlock-fail`
    // hold 期间删掉锁键：等价于「临界区还没结束 TTL 已过期」；之后 watchdog 的 extend 会失败并停表，
    // 结束时的 unlock.lua 必然返回 0。旧配置（ignoreUnlockFail=false）在这里抛 MurLockException。
    const result = await lock.runWithLock(key, 5_000, async () => {
      await inspect.del(key)
      await sleep(60)
      return 'device-evaluated'
    })

    expect(result).toBe('device-evaluated')
    expect(await inspect.exists(key)).toBe(0)
  }, 20_000)
})
