import { describe, expect, it, vi } from 'vitest'
import { SecurityRiskConfigService } from '../../risk.config.service'
import { DEVICE_RISK_LOCK_RELEASE_MS, SecurityRiskDeviceService } from '../device.service'

/**
 * F2 回归（纯单测层）：冷设备首次设备风险评估的锁口径。
 *
 * 线上事故：旧 TTL 200ms 比冷设备评估（DB 读设备 + 逐 IP 黑名单查询 + 策略读取 + 写缓存）还短；
 * 锁过期后 murlock 的 unlock.lua 返回 0 → `MurLockException` 从 finally 抛出 → RiskGuard
 * fail-closed 40667。真实 murlock/Lua 行为由 `murlock.redis.spec.ts` 与
 * `device.service.redis.spec.ts`（真实 Redis）覆盖；这里钉住设备服务的调用口径与互斥仍在使用。
 */

const DEVICE_ID = 'd1_f2_unit'
const LOCK_KEY = `APP:MURLOCK:RISK:DEVICE:${DEVICE_ID}`
const CACHE_KEY = `risk:device:${DEVICE_ID}`

function createDevice(overrides: Record<string, unknown> = {}) {
  return {
    createdAt: new Date('2026-12-18T00:00:00.000Z'),
    ipHistory: [],
    banned: false,
    locked: false,
    private: false,
    ...overrides,
  }
}

function createHarness(
  options: {
    cached?: string | null
    device?: ReturnType<typeof createDevice> | null
    lock?: {
      runWithLock: (key: string, ttl: number, fn: () => Promise<unknown>) => Promise<unknown>
    }
    daysSinceCreated?: number
  } = {},
) {
  const store = new Map<string, string>()
  if (typeof options.cached === 'string') store.set(CACHE_KEY, options.cached)

  const redis = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setEx: vi.fn(async (key: string, _ttl: number, value: string) => {
      store.set(key, value)
      return 'OK'
    }),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  }
  const device = options.device === undefined ? createDevice() : options.device
  const deviceRepo = {
    findDeviceByDeviceId: vi.fn(async () => device),
    // 默认 0.5 天：落在默认 newDeviceDays=1 之内 → DEVICE_NEW（权重 0.3）
    getDeviceCreatedDays: vi.fn(() => options.daysSinceCreated ?? 0.5),
  }
  const sharedIp = { isIpBlacklisted: vi.fn(async () => false) }
  const lock = options.lock ?? {
    runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
  }
  const lockSpy = vi.spyOn(lock, 'runWithLock')

  const service = new SecurityRiskDeviceService(
    { getClient: () => redis } as never,
    new SecurityRiskConfigService(),
    deviceRepo as never,
    lock as never,
    sharedIp as never,
  )

  return { service, redis, deviceRepo, sharedIp, lockSpy, store }
}

describe('securityRiskDeviceService · F2 冷设备评估锁', () => {
  it('缓存未命中：仍通过分布式锁串行化，锁 TTL 用 ≥2s 的兜底值（不再用旧 200ms）', async () => {
    const { service, redis, lockSpy, store, deviceRepo } = createHarness()

    const result = await service.evaluateDevice(DEVICE_ID)

    // 互斥仍在：同一个 deviceId 的评估必须进入锁，而不是绕过锁直接评估
    expect(lockSpy).toHaveBeenCalledTimes(1)
    expect(lockSpy.mock.calls[0]?.[0]).toBe(LOCK_KEY)
    expect(lockSpy.mock.calls[0]?.[1]).toBe(DEVICE_RISK_LOCK_RELEASE_MS)
    expect(DEVICE_RISK_LOCK_RELEASE_MS).toBeGreaterThanOrEqual(2_000)

    expect(deviceRepo.findDeviceByDeviceId).toHaveBeenCalledTimes(1)
    expect(result.type).toBe('DEVICE')
    expect(result.score).toBeCloseTo(0.3, 5)
    expect(result.factors).toContain('DEVICE_NEW')

    // 评估结果写缓存（TTL 600s），供后续请求/并发等待者 double-check 命中
    expect(redis.setEx).toHaveBeenCalledTimes(1)
    expect(redis.setEx.mock.calls[0]?.[0]).toBe(CACHE_KEY)
    expect(redis.setEx.mock.calls[0]?.[1]).toBe(600)
    expect(JSON.parse(store.get(CACHE_KEY) ?? '{}')).toMatchObject({
      deviceId: DEVICE_ID,
      score: 0.3,
      factors: ['DEVICE_NEW'],
    })
  })

  it('缓存命中：不进入锁也不重新评估（重试/后续登录走缓存快路径）', async () => {
    const cached = JSON.stringify({
      deviceId: DEVICE_ID,
      score: 0.3,
      factors: ['DEVICE_NEW'],
      level: 'MEDIUM',
      evaluatedAt: 1_700_000_000_000,
      isNewDevice: true,
      isBanned: false,
      isLocked: false,
      daysSinceCreated: 0.5,
    })
    const { service, lockSpy, deviceRepo } = createHarness({ cached })

    const result = await service.evaluateDevice(DEVICE_ID)

    expect(lockSpy).not.toHaveBeenCalled()
    expect(deviceRepo.findDeviceByDeviceId).not.toHaveBeenCalled()
    expect(result.factors).toContain('DEVICE_NEW')
  })

  it('进入锁前/抢锁时的真实错误（如 Redis 不可达）仍传播，不被 ignoreUnlockFail 吞掉（fail-closed 保留）', async () => {
    const lock = {
      runWithLock: vi.fn(async () => {
        throw new Error('Failed to obtain lock for key ARTIFICIAL: redis-down')
      }),
    }
    const { service, redis } = createHarness({ lock })

    await expect(service.evaluateDevice(DEVICE_ID)).rejects.toThrow('redis-down')
    // 抢锁失败 = 未进入临界区，不应写缓存假装评估成功
    expect(redis.setEx).not.toHaveBeenCalled()
  })

  it('并发调用（无缓存）：锁保持串行；后到的调用在锁内 double-check 命中缓存，只评估一次', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let inCriticalSection = 0
    let maxInCriticalSection = 0
    // 忠实模拟 blocking 锁：后到者排队等待前一个临界区结束，而不是像直通 mock 那样并发进入
    let tail: Promise<void> = Promise.resolve()
    const inner = {
      runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => {
        const previous = tail
        let releaseCurrent: (() => void) | undefined
        tail = new Promise<void>((resolve) => {
          releaseCurrent = resolve
        })
        await previous
        inCriticalSection += 1
        maxInCriticalSection = Math.max(maxInCriticalSection, inCriticalSection)
        try {
          return await fn()
        } finally {
          inCriticalSection -= 1
          releaseCurrent?.()
        }
      }),
    }
    const harness = createHarness({ lock: inner })
    // 第一个评估停在锁内（模拟冷设备慢评估）；第二个调用会阻塞等锁
    harness.deviceRepo.findDeviceByDeviceId.mockImplementation(async () => {
      await gate
      return createDevice()
    })

    const first = harness.service.evaluateDevice(DEVICE_ID)
    // 等第一个调用进入临界区
    await vi.waitFor(() => expect(inner.runWithLock).toHaveBeenCalledTimes(1))
    const second = harness.service.evaluateDevice(DEVICE_ID)
    await new Promise((resolve) => setTimeout(resolve, 20))
    release?.()

    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(maxInCriticalSection).toBe(1)
    // double-check：第二个调用拿到锁后读到缓存，不再查库/重算
    expect(harness.deviceRepo.findDeviceByDeviceId).toHaveBeenCalledTimes(1)
    expect(secondResult.score).toBe(firstResult.score)
  })
})
