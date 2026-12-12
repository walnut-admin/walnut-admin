import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { WalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import { describe, expect, it, vi } from 'vitest'
import { SocketReconcileService } from '../socket-reconcile.service'
import { WalnutAdminSocketEvents } from '../socket.const'
import { SocketService } from '../socket.service'

interface FakeSocket {
  id: string
  data: {
    userId: string
    deviceId: string
    fingerprint: string
    sid: string
    av: number
    realm: string
    ct: string
  }
  emit: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

function fakeSocket(overrides: Partial<FakeSocket['data']> = {}): FakeSocket {
  return {
    id: `socket-${Math.random().toString(16).slice(2)}`,
    data: {
      userId: 'u1',
      deviceId: 'd1',
      fingerprint: 'fp-1',
      sid: 'a'.repeat(32),
      av: 0,
      realm: 'admin',
      ct: 'admin-web',
      ...overrides,
    },
    emit: vi.fn(),
    disconnect: vi.fn(),
  }
}

function makeService(options: {
  sockets: FakeSocket[]
  sessionState?: 'present' | 'missing' | 'error'
  version?: number
  versionByUser?: (userId: string) => number
  versionThrows?: boolean
}) {
  const socketService = new SocketService()
  socketService.socket = {
    sockets: new Map(options.sockets.map((socket) => [socket.id, socket])),
  } as never

  const authSession = {
    getAuthSessionState: vi.fn(async () => options.sessionState ?? 'present'),
  }
  const authz = {
    getVersion: vi.fn(async (userId: string) => {
      if (options.versionThrows === true) throw new Error('redis down')
      return options.versionByUser?.(userId) ?? options.version ?? 0
    }),
  }

  const metricsService = new MetricsService()
  const authMetrics = new AuthMetricsService(metricsService)
  const service = new SocketReconcileService(
    socketService,
    authSession as never,
    authz as never,
    authMetrics,
  )

  return { service, authSession, authz, metricsService }
}

async function metricValues(
  metricsService: MetricsService,
  name: string,
): Promise<Array<{ labels: Record<string, string>; value: number }>> {
  const metric = metricsService.getRegistry().getSingleMetric(name)
  const data = (await metric?.get()) as
    | { values: Array<{ labels: Record<string, string>; value: number }> }
    | undefined
  return data?.values ?? []
}

describe('socketReconcile：无总线时按 Redis 权威状态收敛', () => {
  it('会话键缺失 → FORCE_QUIT + disconnect，记 session_missing', async () => {
    const socket = fakeSocket()
    const { service, metricsService } = makeService({ sockets: [socket], sessionState: 'missing' })

    await service.reconcileOnce()

    expect(socket.emit).toHaveBeenCalledWith(WalnutAdminSocketEvents.FORCE_QUIT, {
      strategy: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    })
    expect(socket.disconnect).toHaveBeenCalledWith(true)
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.socketReconcile)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { reason: 'session_missing' }, value: 1 }),
      ]),
    )
  })

  it('授权版本落后（socket.data.av < Redis av）→ 断开，记 av_stale', async () => {
    const stale = fakeSocket({ userId: 'u1', av: 2 })
    const current = fakeSocket({ userId: 'u2', av: 5 })
    const { service, metricsService } = makeService({
      sockets: [stale, current],
      versionByUser: (userId) => (userId === 'u2' ? 5 : 3),
      sessionState: 'present',
    })

    await service.reconcileOnce()

    expect(stale.disconnect).toHaveBeenCalledOnce()
    expect(current.disconnect).not.toHaveBeenCalled()
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.socketReconcile)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { reason: 'av_stale' }, value: 1 }),
      ]),
    )
  })

  it('会话在场 + 版本一致 → 不断开；成功时刻被记录', async () => {
    const socket = fakeSocket({ av: 3 })
    const { service, metricsService } = makeService({ sockets: [socket], version: 3 })

    await service.reconcileOnce()

    expect(socket.disconnect).not.toHaveBeenCalled()
    const lastSuccess = (await metricsService
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.socketReconcileLastSuccess)
      ?.get()) as { values: Array<{ value: number }> }
    expect(lastSuccess.values[0]?.value).toBeGreaterThan(0)
  })

  it('redis 读失败（会话探测 error）→ 不断开，记 error', async () => {
    const socket = fakeSocket()
    const { service, authz, metricsService } = makeService({
      sockets: [socket],
      sessionState: 'error',
    })

    await service.reconcileOnce()

    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(authz.getVersion).not.toHaveBeenCalled()
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.socketReconcile)).toEqual(
      expect.arrayContaining([expect.objectContaining({ labels: { reason: 'error' }, value: 1 })]),
    )
  })

  it('版本读失败 → 不断开，记 error', async () => {
    const socket = fakeSocket()
    const { service, metricsService } = makeService({ sockets: [socket], versionThrows: true })

    await service.reconcileOnce()

    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.socketReconcile)).toEqual(
      expect.arrayContaining([expect.objectContaining({ labels: { reason: 'error' }, value: 1 })]),
    )
  })

  it('批量校验：50 个一批并发，全部连接都会被检查', async () => {
    const sockets = Array.from({ length: 120 }, () => fakeSocket())
    const { service, authz } = makeService({ sockets, version: 0 })

    await service.reconcileOnce()

    expect(authz.getVersion).toHaveBeenCalledTimes(120)
    for (const socket of sockets) {
      expect(socket.disconnect).not.toHaveBeenCalled()
    }
  })

  it('sid 缺失的旧连接跳过会话维度，仍做 av 校验', async () => {
    const socket = fakeSocket({ sid: '', av: 1 })
    const { service, authSession } = makeService({ sockets: [socket], version: 2 })

    await service.reconcileOnce()

    expect(authSession.getAuthSessionState).not.toHaveBeenCalled()
    expect(socket.disconnect).toHaveBeenCalledOnce()
  })
})
