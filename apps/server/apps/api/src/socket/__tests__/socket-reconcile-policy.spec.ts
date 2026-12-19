import { EventEmitter } from 'node:events'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SocketReconcileService } from '../socket-reconcile.service'
import { SocketService } from '../socket.service'

/**
 * socket reconcile 周期消费 Policy Center auth.event-bus.tunables：
 * observe 候选不应用（默认 60000ms）；enforce 应用候选；越界回落默认。
 * 通过 spy setInterval 捕获定时器周期（不实际等待定时器）。
 */

function makeRuntime(
  mode: 'enforce' | 'observe',
  value: unknown,
  state: { mode: 'enforce' | 'observe'; value: unknown } = { mode, value },
) {
  const resolveRuntimePolicy = vi.fn(async (_key: string, options: { baseline: unknown }) => ({
    key: 'auth.event-bus.tunables',
    value: state.mode === 'enforce' ? state.value : options.baseline,
    candidate: state.value,
    mode: state.mode,
    configuredMode: state.mode,
    expired: false,
    source: 'policy-center',
    version: 1,
    readFailed: false,
    decision: state.mode === 'enforce' ? 'applied' : 'would_apply',
    reason: state.mode === 'enforce' ? 'enforce_applied' : 'observe_would_apply',
    changed: true,
    note: null,
  }))
  return { resolveRuntimePolicy, state }
}

function makeService(runtime: unknown, emitter?: EventEmitter) {
  const metricsService = new MetricsService()
  const authMetrics = new AuthMetricsService(metricsService)
  const socketService = new SocketService()
  socketService.socket = null
  const service = new SocketReconcileService(
    socketService,
    { getAuthSessionState: vi.fn() } as never,
    { getVersion: vi.fn() } as never,
    authMetrics,
    undefined,
    runtime as never,
    emitter as never,
  )
  return { service, runtime }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('socketReconcileService · auth.event-bus.tunables', () => {
  it('observe：候选 6000ms 不生效，定时器仍为默认 60000ms', async () => {
    const runtime = makeRuntime('observe', {
      publishTimeoutMs: 500,
      socketReconcileIntervalMs: 6000,
    })
    const { service } = makeService(runtime)
    const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockReturnValue({
      unref: () => undefined,
    } as never)

    await service.onModuleInit()
    expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000)
    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledWith(
      'auth.event-bus.tunables',
      expect.objectContaining({
        baseline: { publishTimeoutMs: 500, socketReconcileIntervalMs: 60000 },
      }),
    )
    service.onModuleDestroy()
  })

  it('enforce：应用候选周期 6000ms；越界回落 60000ms', async () => {
    const enforced = makeService(
      makeRuntime('enforce', { publishTimeoutMs: 500, socketReconcileIntervalMs: 6000 }),
    )
    const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockReturnValue({
      unref: () => undefined,
    } as never)
    await enforced.service.onModuleInit()
    expect(intervalSpy).toHaveBeenLastCalledWith(expect.any(Function), 6000)
    enforced.service.onModuleDestroy()

    const invalid = makeService(
      makeRuntime('enforce', { publishTimeoutMs: 500, socketReconcileIntervalMs: 1000 }),
    )
    await invalid.service.onModuleInit()
    expect(intervalSpy).toHaveBeenLastCalledWith(expect.any(Function), 60_000)
    invalid.service.onModuleDestroy()
  })

  it('运行期 auth.policy.changed：安全重置定时器并应用新周期（无需重启）', async () => {
    const runtime = makeRuntime('enforce', {
      publishTimeoutMs: 500,
      socketReconcileIntervalMs: 60_000,
    })
    const emitter = new EventEmitter()
    const { service } = makeService(runtime, emitter)
    const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockReturnValue({
      unref: () => undefined,
    } as never)
    const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined)

    await service.onModuleInit()
    expect(service.getIntervalMs()).toBe(60_000)
    expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000)

    runtime.state.value = { publishTimeoutMs: 500, socketReconcileIntervalMs: 6_000 }
    emitter.emit(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, {
      key: 'auth.event-bus.tunables',
    })

    await vi.waitFor(() => expect(service.getIntervalMs()).toBe(6_000))
    expect(clearSpy).toHaveBeenCalled()
    expect(intervalSpy).toHaveBeenLastCalledWith(expect.any(Function), 6_000)

    // 无关 key 不改周期
    runtime.state.value = { publishTimeoutMs: 500, socketReconcileIntervalMs: 7_000 }
    emitter.emit(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, { key: 'auth.client-policy' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(service.getIntervalMs()).toBe(6_000)

    service.onModuleDestroy()
    expect(clearSpy).toHaveBeenCalled()
  })
})
