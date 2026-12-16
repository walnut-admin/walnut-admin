import { describe, expect, it, vi } from 'vitest'
import { getWalnutAdminCacheKey } from '../../cache.service'
import {
  AppTechCacheWorkerHeartbeatService,
  WORKER_HEARTBEAT_KEY,
  WORKER_HEARTBEAT_TTL_SECONDS,
} from '../worker-heartbeat.service'

function createService(client: {
  isOpen: boolean
  isReady: boolean
  set: (...args: unknown[]) => Promise<unknown>
  del: (...args: unknown[]) => Promise<unknown>
}) {
  return new AppTechCacheWorkerHeartbeatService({
    getClient: () => client,
  } as never)
}

describe('worker heartbeat：TTL 心跳键（无 HTTP 探针的存活信号）', () => {
  it('beat 写带 TTL 的心跳键（值只含实例标识 / 角色 / 时间）', async () => {
    const set = vi.fn(async () => 'OK')
    const client = { isOpen: true, isReady: true, set, del: vi.fn(async () => 1) }
    const service = createService(client)
    const now = new Date('2026-12-16T10:00:00.000Z')

    await expect(service.beat(now)).resolves.toBe(true)

    expect(set).toHaveBeenCalledOnce()
    const [key, raw, options] = set.mock.calls[0] as unknown as [string, string, { EX: number }]
    expect(key).toBe(getWalnutAdminCacheKey(WORKER_HEARTBEAT_KEY))
    expect(options).toEqual({ EX: WORKER_HEARTBEAT_TTL_SECONDS })
    const payload = JSON.parse(raw) as Record<string, unknown>
    expect(payload).toMatchObject({ role: expect.any(String), at: now.toISOString() })
    expect(Object.keys(payload).sort()).toEqual(['at', 'instanceId', 'role'])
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

  it('onModuleInit 写首拍并启动定时器；onModuleDestroy 清定时器并删键', async () => {
    const set = vi.fn(async () => 'OK')
    const del = vi.fn(async () => 1)
    const service = createService({ isOpen: true, isReady: true, set, del })

    await service.onModuleInit()
    expect(set).toHaveBeenCalledOnce()
    await service.onModuleDestroy()
    expect(del).toHaveBeenCalledWith(getWalnutAdminCacheKey(WORKER_HEARTBEAT_KEY))
  })
})
