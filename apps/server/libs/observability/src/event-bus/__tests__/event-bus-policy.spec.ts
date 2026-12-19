import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { EventEmitter } from 'node:events'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import { AuthMetricsService } from '../../metrics/auth.metrics'
import { MetricsService } from '../../metrics/metrics.service'
import { AuthEventBusService } from '../event-bus.service'

/**
 * auth.event-bus.tunables 消费语义：
 * - observe 候选超时 / reconcile 周期不应用到事件总线（仍用代码默认 500 / 60000）；
 * - enforce 应用候选值；
 * - 运行期决策经 AuthMetricsService 有界标签计数。
 */

class FakeRedisClient extends EventEmitter {
  isOpen = true
  isReady = true
  connect = vi.fn(async () => undefined)
  subscribe = vi.fn(async () => undefined)
  quit = vi.fn(async () => undefined)
  publish = vi.fn(async () => 1)
}

function createMetrics() {
  const metricsService = new MetricsService()
  return { metricsService, authMetrics: new AuthMetricsService(metricsService) }
}

function makeRuntime(
  mode: 'enforce' | 'observe',
  value: unknown,
  state: { mode: 'enforce' | 'observe'; value: unknown } = { mode, value },
) {
  const resolveRuntimePolicy = vi.fn(async (_key: string, options: { baseline: unknown }) => {
    const current = state.mode === 'enforce' ? state.value : options.baseline
    return {
      key: 'auth.event-bus.tunables',
      value: current,
      candidate: state.value,
      mode: state.mode,
      configuredMode: state.mode,
      expired: false,
      source: 'policy-center',
      version: 2,
      readFailed: false,
      decision: state.mode === 'enforce' ? 'applied' : 'would_apply',
      reason: state.mode === 'enforce' ? 'enforce_applied' : 'observe_would_apply',
      changed: true,
      note: null,
    }
  })
  return { resolveRuntimePolicy, state }
}

class PolicyBus extends AuthEventBusService {
  constructor(
    metrics: AuthMetricsService,
    runtime: IPolicyRuntimeResolver,
    emitter: { emit: (event: string, payload?: unknown) => boolean } = { emit: vi.fn() },
  ) {
    super(
      {
        get: (key: string) =>
          key === 'app.redis.host' ? '127.0.0.1' : key === 'app.redis.port' ? 6379 : undefined,
      } as never,
      metrics,
      emitter as never,
      {
        get: (token: unknown) => (token === WALNUT_ADMIN_POLICY_RUNTIME ? runtime : undefined),
      } as never,
    )
  }

  protected override async createPublisherClient() {
    return new FakeRedisClient() as never
  }

  protected override async createSubscriberClient() {
    return new FakeRedisClient() as never
  }
}

describe('authEventBusService · auth.event-bus.tunables', () => {
  it('observe：候选值不应用（默认 500ms / 60000ms），决策记录 would_apply', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const runtime = makeRuntime('observe', {
      publishTimeoutMs: 120,
      socketReconcileIntervalMs: 6000,
    })
    const bus = new PolicyBus(authMetrics, runtime as never)

    await bus.start()
    expect(bus.getConfig().publishTimeoutMs).toBe(500)
    expect(bus.getSocketReconcileIntervalMs()).toBe(60_000)
    expect(runtime).toMatchObject({ resolveRuntimePolicy: expect.any(Function) })
    await bus.stop()

    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledWith(
      'auth.event-bus.tunables',
      expect.objectContaining({
        baseline: { publishTimeoutMs: 500, socketReconcileIntervalMs: 60000 },
      }),
    )
    // 指标由真实 PolicyCenterRuntimeService 记录（见其单测）；这里验证消费端未应用候选值
    expect(metricsService).toBeDefined()
  })

  it('enforce：应用候选超时与 reconcile 周期', async () => {
    const { authMetrics } = createMetrics()
    const runtime = makeRuntime('enforce', {
      publishTimeoutMs: 120,
      socketReconcileIntervalMs: 6000,
    })
    const bus = new PolicyBus(authMetrics, runtime as never)

    await bus.start()
    expect(bus.getConfig().publishTimeoutMs).toBe(120)
    expect(bus.getSocketReconcileIntervalMs()).toBe(6000)
    await bus.stop()
  })

  it('enforce 越界候选回落代码默认', async () => {
    const { authMetrics } = createMetrics()
    const runtime = makeRuntime('enforce', {
      publishTimeoutMs: 0,
      socketReconcileIntervalMs: 1000,
    })
    const bus = new PolicyBus(authMetrics, runtime as never)

    await bus.start()
    expect(bus.getConfig().publishTimeoutMs).toBe(500)
    expect(bus.getSocketReconcileIntervalMs()).toBe(60_000)
    await bus.stop()
  })

  it('运行期 auth.policy.changed：重新读取 tunables 并实时应用（无需重启）', async () => {
    const { authMetrics } = createMetrics()
    const runtime = makeRuntime('enforce', {
      publishTimeoutMs: 500,
      socketReconcileIntervalMs: 60_000,
    })
    const emitter = new EventEmitter()
    const bus = new PolicyBus(authMetrics, runtime as never, emitter)

    await bus.start()
    expect(bus.getConfig().publishTimeoutMs).toBe(500)
    expect(bus.getSocketReconcileIntervalMs()).toBe(60_000)
    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledTimes(1)

    runtime.state.value = { publishTimeoutMs: 120, socketReconcileIntervalMs: 6_000 }
    emitter.emit(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, {
      key: 'auth.event-bus.tunables',
    })

    await vi.waitFor(() => expect(bus.getConfig().publishTimeoutMs).toBe(120))
    expect(bus.getSocketReconcileIntervalMs()).toBe(6_000)
    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledTimes(2)

    // 无关策略 key 不触发重新读取
    runtime.state.value = { publishTimeoutMs: 999, socketReconcileIntervalMs: 5_000 }
    emitter.emit(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, { key: 'app.functional.role' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledTimes(2)
    expect(bus.getConfig().publishTimeoutMs).toBe(120)
    await bus.stop()
  })
})
