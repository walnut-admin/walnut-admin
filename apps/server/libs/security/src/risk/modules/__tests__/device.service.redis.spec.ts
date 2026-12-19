import type { WalnutLockService } from '@walnut-server/lock'
import process from 'node:process'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { AppTechLockModule, WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { createClient } from 'redis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SecurityRiskConfigService } from '../../risk.config.service'
import { SecurityRiskDeviceService } from '../device.service'

/* eslint-disable turbo/no-undeclared-env-vars -- 真实 Redis 回归由外部 env 显式开启，默认 skip；不进构建产物 */
/**
 * F2 真实 Redis 回归（默认 skip；`WALNUT_LOCK_REDIS_TEST=1` 才跑）：真实 murlock（lock.module.ts
 * 装配）+ 真实 Redis 驱动真实的 `SecurityRiskDeviceService.evaluateDevice`——① 冷设备评估 500ms
 * （旧 200ms TTL 的 2.5 倍）成功、不再 40667；② 评估中途锁键被删（unlock 返回 0）已成功结果不被
 * MurLockException 覆盖；③ 同设备并发串行 + double-check 只评估一次。
 * 隔离：逻辑库 `WALNUT_LOCK_REDIS_DB`（默认 15）+ 本轮唯一 deviceId；只 DEL 本用例的两个 key，不 FLUSHDB。
 */
const ENABLED = process.env.WALNUT_LOCK_REDIS_TEST === '1'
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const REDIS_DB = Number.parseInt(process.env.WALNUT_LOCK_REDIS_DB ?? '15', 10)
const REDIS_HOST = process.env.APP_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number.parseInt(process.env.APP_REDIS_PORT ?? '6379', 10)
const REDIS_PASS = process.env.APP_REDIS_PASS

const deviceIds: string[] = []
function newDeviceId(tag: string): string {
  const id = `d1_walnut_lockreg_${RUN_ID}_${tag}`
  deviceIds.push(id)
  return id
}
function lockKeyOf(deviceId: string): string {
  return `APP:MURLOCK:RISK:DEVICE:${deviceId}`
}
function cacheKeyOf(deviceId: string): string {
  return `risk:device:${deviceId}`
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function createDevice() {
  return {
    createdAt: new Date('2026-12-18T00:00:00.000Z'),
    ipHistory: [],
    banned: false,
    locked: false,
    private: false,
  }
}

describe.skipIf(!ENABLED)(
  'securityRiskDeviceService · 真实 murlock + Redis（F2 冷设备场景）',
  () => {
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
      try {
        for (const deviceId of deviceIds) {
          // node-redis v6 的 DEL 只接一个 RedisVariadicArgument：逐键删，避免把多键当第二个参数
          await inspect.del(cacheKeyOf(deviceId))
          await inspect.del(lockKeyOf(deviceId))
        }
      } finally {
        await moduleRef?.close().catch(() => undefined)
        await inspect?.quit().catch(() => undefined)
      }
    })

    function createService(options: {
      findDevice: () => Promise<ReturnType<typeof createDevice> | null>
      sharedIp?: { isIpBlacklisted: (ip: string) => Promise<boolean> }
    }) {
      const redisClient = {
        get: async (key: string) => (await inspect.get(key)) ?? null,
        setEx: async (key: string, ttl: number, value: string) => inspect.setEx(key, ttl, value),
        del: async (key: string) => inspect.del(key),
      }
      const deviceRepo = {
        findDeviceByDeviceId: vi.fn(options.findDevice),
        // 0.5 天：默认 newDeviceDays=1 之内 → DEVICE_NEW（0.3），与线上冷设备读数一致
        getDeviceCreatedDays: vi.fn(() => 0.5),
      }
      const sharedIp = options.sharedIp ?? { isIpBlacklisted: vi.fn(async () => false) }
      const service = new SecurityRiskDeviceService(
        { getClient: () => redisClient } as never,
        new SecurityRiskConfigService(),
        deviceRepo as never,
        lock,
        sharedIp as never,
      )
      return { service, deviceRepo, sharedIp }
    }

    it('冷设备评估耗时 500ms（旧 200ms TTL 的 2.5 倍）：成功返回并写缓存，锁正常释放', async () => {
      const deviceId = newDeviceId('slow')
      const { service, deviceRepo } = createService({
        findDevice: async () => {
          await sleep(500)
          return createDevice()
        },
      })

      const startedAt = Date.now()
      const result = await service.evaluateDevice(deviceId)
      const elapsed = Date.now() - startedAt

      expect(elapsed).toBeGreaterThanOrEqual(450)
      expect(result.score).toBeCloseTo(0.3, 5)
      expect(result.factors).toContain('DEVICE_NEW')
      expect(deviceRepo.findDeviceByDeviceId).toHaveBeenCalledTimes(1)
      // 结果已缓存、锁已释放
      expect(await inspect.exists(cacheKeyOf(deviceId))).toBe(1)
      expect(await inspect.ttl(cacheKeyOf(deviceId))).toBeGreaterThan(0)
      expect(await inspect.exists(lockKeyOf(deviceId))).toBe(0)
    }, 20_000)

    it('评估中途锁键丢失（等价 TTL 过期/被删 → unlock 返回 0）：已完成的评估仍成功，不被 40667 覆盖', async () => {
      const deviceId = newDeviceId('unlockfail')
      const { service, deviceRepo } = createService({
        findDevice: async () => {
          await sleep(450)
          return createDevice()
        },
      })

      const pending = service.evaluateDevice(deviceId)
      // 等真实 murlock 拿到锁后把 key 删掉（模拟 TTL 过期/持有权丢失）
      await vi.waitFor(
        async () => {
          expect(await inspect.exists(lockKeyOf(deviceId))).toBe(1)
        },
        { timeout: 5_000, interval: 20 },
      )
      await inspect.del(lockKeyOf(deviceId))

      const result = await pending
      expect(result.score).toBeCloseTo(0.3, 5)
      expect(result.factors).toContain('DEVICE_NEW')
      expect(deviceRepo.findDeviceByDeviceId).toHaveBeenCalledTimes(1)
      expect(await inspect.exists(cacheKeyOf(deviceId))).toBe(1)
      // unlock 返回 0 后锁键本就不存在，不应被重新创建
      expect(await inspect.exists(lockKeyOf(deviceId))).toBe(0)
    }, 20_000)

    it('同一设备并发评估：真实锁串行 + 锁内 double-check，只查库/评估一次', async () => {
      const deviceId = newDeviceId('concurrent')
      let activeRepoCalls = 0
      let maxActiveRepoCalls = 0
      const { service, deviceRepo } = createService({
        findDevice: async () => {
          activeRepoCalls += 1
          maxActiveRepoCalls = Math.max(maxActiveRepoCalls, activeRepoCalls)
          try {
            await sleep(350)
            return createDevice()
          } finally {
            activeRepoCalls -= 1
          }
        },
      })

      const [first, second] = await Promise.all([
        service.evaluateDevice(deviceId),
        service.evaluateDevice(deviceId),
      ])

      expect(maxActiveRepoCalls).toBe(1)
      expect(deviceRepo.findDeviceByDeviceId).toHaveBeenCalledTimes(1)
      expect(first.score).toBeCloseTo(0.3, 5)
      expect(second.score).toBe(first.score)
      expect(second.factors).toEqual(first.factors)
      expect(await inspect.exists(lockKeyOf(deviceId))).toBe(0)
    }, 20_000)
  },
)
