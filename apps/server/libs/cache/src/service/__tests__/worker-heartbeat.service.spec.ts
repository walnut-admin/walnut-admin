import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AppTechCacheWorkerHeartbeatService,
  WORKER_HEARTBEAT_TTL_SECONDS,
  workerHeartbeatKeyFor,
  workerHeartbeatKeyPattern,
} from '../worker-heartbeat.service'

function createService(client: unknown) {
  return new AppTechCacheWorkerHeartbeatService({
    getClient: () => client,
  } as never)
}

const ORIGINAL_HOSTNAME = process.env.HOSTNAME

afterEach(() => {
  if (ORIGINAL_HOSTNAME === undefined) delete process.env.HOSTNAME
  else process.env.HOSTNAME = ORIGINAL_HOSTNAME
})

describe('worker heartbeat：TTL 每实例心跳键（无 HTTP 探针的存活信号）', () => {
  it('beat 写带 TTL 的每实例心跳键（值只含实例标识 / 角色 / 时间）', async () => {
    process.env.HOSTNAME = 'worker-spec-a'
    const set = vi.fn(async () => 'OK')
    const client = { isOpen: true, isReady: true, set, del: vi.fn(async () => 1) }
    const service = createService(client)
    const now = new Date('2026-12-16T10:00:00.000Z')

    await expect(service.beat(now)).resolves.toBe(true)

    expect(set).toHaveBeenCalledOnce()
    const [key, raw, options] = set.mock.calls[0] as unknown as [string, string, { EX: number }]
    expect(options).toEqual({ EX: WORKER_HEARTBEAT_TTL_SECONDS })
    const payload = JSON.parse(raw) as Record<string, unknown>
    expect(payload).toMatchObject({
      instanceId: 'worker-spec-a',
      role: expect.any(String),
      at: now.toISOString(),
    })
    expect(Object.keys(payload).sort()).toEqual(['at', 'instanceId', 'role'])
    expect(key).toBe(workerHeartbeatKeyFor('worker-spec-a'))
    expect(key).toBe('WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:worker-spec-a')
    expect(workerHeartbeatKeyPattern()).toBe('WALNUT_CACHE_AUTH:WORKER:HEARTBEAT:*')
  })

  it('未连接 / 命令失败 → 返回 false 且只 warn（不拖垮 worker 启动 / cron）', async () => {
    const serviceDisconnected = createService({
      isOpen: false,
      isReady: false,
      set: vi.fn(),
      del: vi.fn(),
    })
    await expect(serviceDisconnected.beat()).resolves.toBe(false)

    const serviceFailing = createService({
      isOpen: true,
      isReady: true,
      set: vi.fn(async () => {
        throw new Error('redis down')
      }),
      del: vi.fn(async () => 1),
    })
    await expect(serviceFailing.beat()).resolves.toBe(false)
  })

  it('多 worker 各写自己的键不互相覆盖；关闭只删自己的键', async () => {
    const entries = new Map<string, string>()
    const set = vi.fn(async (key: string, value: string) => {
      entries.set(key, value)
      return 'OK'
    })
    const del = vi.fn(async (key: string) => (entries.delete(key) ? 1 : 0))
    const client = { isOpen: true, isReady: true, set, del }

    process.env.HOSTNAME = 'worker-a'
    const workerA = createService(client)
    process.env.HOSTNAME = 'worker-b'
    const workerB = createService(client)

    await workerA.beat(new Date('2026-12-16T10:00:00.000Z'))
    await workerB.beat(new Date('2026-12-16T10:00:05.000Z'))

    const keyA = workerHeartbeatKeyFor('worker-a')
    const keyB = workerHeartbeatKeyFor('worker-b')
    expect(keyA).not.toBe(keyB)
    expect([...entries.keys()].sort()).toEqual([keyA, keyB].sort())

    await workerA.onModuleDestroy()
    expect(del).toHaveBeenCalledWith(keyA)
    expect(entries.has(keyA)).toBe(false)
    // B 的心跳不被 A 的关闭误删
    expect(entries.has(keyB)).toBe(true)
    await workerB.onModuleDestroy()
    expect(entries.has(keyB)).toBe(false)
  })

  it('onModuleInit 写首拍并启动定时器；onModuleDestroy 清定时器并删自己的键', async () => {
    process.env.HOSTNAME = 'worker-init'
    const set = vi.fn(async (_key: string, _value: string) => 'OK')
    const del = vi.fn(async (_key: string) => 1)
    const service = createService({ isOpen: true, isReady: true, set, del })

    await service.onModuleInit()
    expect(set).toHaveBeenCalledOnce()
    const writtenKey = set.mock.calls[0]?.[0]
    expect(writtenKey).toBe(workerHeartbeatKeyFor('worker-init'))
    await service.onModuleDestroy()
    expect(del).toHaveBeenCalledWith(writtenKey)
  })
})
