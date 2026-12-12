import { EventEmitter } from 'node:events'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthMetricsService } from '../../metrics/auth.metrics'
import { AUTH_METRIC_NAMES } from '../../metrics/metrics.const'
import { MetricsService } from '../../metrics/metrics.service'
import {
  resolveAuthEventBusChannel,
  resolveAuthEventBusConfig,
  resolveInstanceId,
  resolveSocketReconcileConfig,
} from '../event-bus.config'
import { AuthEventBusService } from '../event-bus.service'
import {
  AUTH_BUS_MAX_MESSAGE_BYTES,
  createAuthBusEnvelope,
  parseAuthBusEnvelope,
} from '../event-bus.types'

function createMetrics() {
  const metricsService = new MetricsService()
  return { metricsService, authMetrics: new AuthMetricsService(metricsService) }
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

function configServiceStub(values: Record<string, unknown> = {}) {
  return {
    get: (key: string) =>
      key === 'app.redis.host'
        ? '127.0.0.1'
        : key === 'app.redis.port'
          ? 6379
          : key === 'app.redis.pass'
            ? undefined
            : values[key],
  } as never
}

/** 只实现事件总线用到的 Redis 子集；`publish` 行为由用例注入 */
class FakeRedisClient extends EventEmitter {
  isOpen = true
  isReady = true
  connect = vi.fn(async () => undefined)
  subscribe = vi.fn(async () => undefined)
  quit = vi.fn(async () => undefined)
  publish = vi.fn(async () => 1)
}

class TestableBus extends AuthEventBusService {
  constructor(
    private readonly publisherStub: FakeRedisClient,
    private readonly subscriberStub: FakeRedisClient,
    metrics: AuthMetricsService,
    emitter: { emit: ReturnType<typeof vi.fn> },
  ) {
    super(configServiceStub(), metrics, emitter as never)
  }

  protected override async createPublisherClient() {
    return this.publisherStub as never
  }

  protected override async createSubscriberClient() {
    return this.subscriberStub as never
  }
}

const ENV_KEYS = [
  'INSTANCE_ID',
  'HOSTNAME',
  'APP_CACHE_PREFIX',
  'AUTH_EVENT_BUS_ENABLED',
  'AUTH_EVENT_BUS_CHANNEL',
  'AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS',
  'AUTH_SOCKET_RECONCILE_INTERVAL_MS',
] as const

let savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
  }
  process.env.INSTANCE_ID = 'self-instance'
  Reflect.deleteProperty(process.env, 'AUTH_EVENT_BUS_ENABLED')
  Reflect.deleteProperty(process.env, 'AUTH_EVENT_BUS_CHANNEL')
  Reflect.deleteProperty(process.env, 'AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS')
  Reflect.deleteProperty(process.env, 'APP_CACHE_PREFIX')
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('事件总线 env 解析', () => {
  it('默认：启用、通道带 WALNUT_CACHE 前缀、实例 id 可覆盖', () => {
    const config = resolveAuthEventBusConfig({
      INSTANCE_ID: 'api-1',
      APP_INSTANCE_ROLE: 'api',
    })

    expect(config.enabled).toBe(true)
    expect(config.channel).toBe('WALNUT_CACHE_AUTH_EVENTS_V1')
    expect(config.publishTimeoutMs).toBe(500)
    expect(config.instanceId).toBe('api-1')
  })

  it('aPP_CACHE_PREFIX / AUTH_EVENT_BUS_CHANNEL 的优先级与回滚开关', () => {
    expect(resolveAuthEventBusChannel({ APP_CACHE_PREFIX: 'WALNUT_CACHE_IT_abc' })).toBe(
      'WALNUT_CACHE_IT_abc_AUTH_EVENTS_V1',
    )
    expect(
      resolveAuthEventBusChannel({
        APP_CACHE_PREFIX: 'WALNUT_CACHE_IT_abc',
        AUTH_EVENT_BUS_CHANNEL: 'custom.channel',
      }),
    ).toBe('custom.channel')

    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: 'false' }).enabled).toBe(false)
    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: '0' }).enabled).toBe(false)
    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: 'dirty' }).enabled).toBe(true)
  })

  it('iNSTANCE_ID > HOSTNAME > os.hostname；超时 / reconcile 周期脏值回落默认', () => {
    expect(resolveInstanceId({ INSTANCE_ID: 'i-1', HOSTNAME: 'host-1' }, 'os-host')).toBe('i-1')
    expect(resolveInstanceId({ HOSTNAME: 'host-1' }, 'os-host')).toBe('host-1')
    expect(resolveInstanceId({}, 'os-host')).toBe('os-host')

    expect(
      resolveAuthEventBusConfig({ AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS: '0' }).publishTimeoutMs,
    ).toBe(500)
    expect(
      resolveAuthEventBusConfig({ AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS: '120' }).publishTimeoutMs,
    ).toBe(120)
    expect(resolveSocketReconcileConfig({}).intervalMs).toBe(60_000)
    expect(
      resolveSocketReconcileConfig({ AUTH_SOCKET_RECONCILE_INTERVAL_MS: '1000' }).intervalMs,
    ).toBe(60_000)
  })
})

describe('信封解析（不炸）', () => {
  it('合法信封解析成功', () => {
    const raw = JSON.stringify(
      createAuthBusEnvelope(
        'auth.session.revoked',
        { userId: 'u1' },
        { instanceId: 'peer', id: 'id-1', at: '2026-12-13T00:00:00.000Z' },
      ),
    )

    const parsed = parseAuthBusEnvelope(raw)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.envelope.id).toBe('id-1')
      expect(parsed.envelope.type).toBe('auth.session.revoked')
    }
  })

  it.each([
    ['非法 JSON', '{bad', 'invalid'],
    ['非对象', '[1,2,3]', 'invalid'],
    [
      '未知版本',
      JSON.stringify({ v: 2, id: 'x', type: 'auth.session.revoked' }),
      'unknown_version',
    ],
    [
      '未知类型',
      JSON.stringify({
        v: 1,
        id: 'x',
        type: 'auth.unknown',
        at: 't',
        instanceId: 'p',
        payload: {},
      }),
      'unknown_type',
    ],
    ['缺字段', JSON.stringify({ v: 1, id: 'x', type: 'auth.session.revoked' }), 'invalid'],
  ])('%s → %s', (_name, raw, reason) => {
    expect(parseAuthBusEnvelope(raw)).toEqual({ ok: false, reason })
  })
})

describe('事件总线：自身跳过 / 去重 / 未知消息 / 发布降级', () => {
  it('跳过自身 instanceId（本地 emit 已是主路径，避免双踢）', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const bus = new TestableBus(new FakeRedisClient(), new FakeRedisClient(), authMetrics, emitter)

    bus.handleRawMessage(
      JSON.stringify(
        createAuthBusEnvelope(
          'auth.session.revoked',
          { userId: 'u1' },
          { instanceId: 'self-instance' },
        ),
      ),
    )

    expect(emitter.emit).not.toHaveBeenCalled()
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusReceive)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'self' },
          value: 1,
        }),
      ]),
    )
  })

  it('重复 id 只投递一次；未知类型 / 未知版本 / 非法 JSON 不投递也不抛', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const bus = new TestableBus(new FakeRedisClient(), new FakeRedisClient(), authMetrics, emitter)

    const duplicate = JSON.stringify(
      createAuthBusEnvelope(
        'auth.authz.version.bumped',
        { userId: 'u1', version: 2 },
        { instanceId: 'peer', id: 'dup-1' },
      ),
    )

    bus.handleRawMessage(duplicate)
    bus.handleRawMessage(duplicate)
    expect(emitter.emit).toHaveBeenCalledTimes(1)
    expect(emitter.emit).toHaveBeenCalledWith(
      'event.auth.authz.version.bumped',
      expect.objectContaining({ userId: 'u1', version: 2 }),
    )

    expect(() =>
      bus.handleRawMessage(
        JSON.stringify({
          v: 1,
          id: 'x',
          type: 'auth.not_real',
          at: 't',
          instanceId: 'p',
          payload: {},
        }),
      ),
    ).not.toThrow()
    expect(() =>
      bus.handleRawMessage(JSON.stringify({ v: 99, id: 'x', type: 'auth.session.revoked' })),
    ).not.toThrow()
    expect(() => bus.handleRawMessage('{bad')).not.toThrow()

    const receives = await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusReceive)
    expect(receives).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.authz.version.bumped', result: 'ok' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { type: 'auth.authz.version.bumped', result: 'duplicate' },
          value: 1,
        }),
        expect.objectContaining({ labels: { type: 'unknown', result: 'unknown' }, value: 1 }),
        expect.objectContaining({ labels: { type: 'unknown', result: 'invalid' }, value: 2 }),
      ]),
    )
  })

  it('乱序事件（旧版本后到）不抛错，按 id 独立处理', () => {
    const { authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const bus = new TestableBus(new FakeRedisClient(), new FakeRedisClient(), authMetrics, emitter)

    const newer = JSON.stringify(
      createAuthBusEnvelope(
        'auth.authz.version.bumped',
        { userId: 'u1', version: 5 },
        { instanceId: 'peer', id: 'v5', at: '2026-12-13T00:00:01.000Z' },
      ),
    )
    const older = JSON.stringify(
      createAuthBusEnvelope(
        'auth.authz.version.bumped',
        { userId: 'u1', version: 3 },
        { instanceId: 'peer', id: 'v3', at: '2026-12-13T00:00:00.000Z' },
      ),
    )

    expect(() => {
      bus.handleRawMessage(newer)
      bus.handleRawMessage(older)
    }).not.toThrow()
    expect(emitter.emit).toHaveBeenCalledTimes(2)
  })

  it('publish 失败/超时只计数：本地 emit 仍发生，emit 不抛', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const publisher = new FakeRedisClient()
    publisher.publish.mockRejectedValue(new Error('redis down'))
    const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, emitter)

    await bus.start()
    expect(bus.isUp()).toBe(true)

    bus.emit('auth.session.revoked', { userId: 'u1' })

    expect(emitter.emit).toHaveBeenCalledWith('event.auth.session.revoked', { userId: 'u1' })
    await vi.waitFor(async () => {
      expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusPublish)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            labels: { type: 'auth.session.revoked', result: 'failure' },
            value: 1,
          }),
        ]),
      )
    })
  })

  it('publish 超时 → result="timeout"，不阻塞调用方', async () => {
    process.env.AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS = '20'
    const { metricsService, authMetrics } = createMetrics()
    const publisher = new FakeRedisClient()
    publisher.publish.mockImplementation(async () => new Promise<number>(() => undefined))
    const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, { emit: vi.fn() })

    await bus.start()

    await expect(bus.publish('auth.session.revoked', { userId: 'u1' })).resolves.toBe(false)
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusPublish)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'timeout' },
          value: 1,
        }),
      ]),
    )
  })

  it('publishToPeers 只发远端、不本地 emit（OAuth SSE 本地已投递）', async () => {
    const { authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const publisher = new FakeRedisClient()
    const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, emitter)

    await bus.start()
    bus.publishToPeers('auth.oauth.sse.ready', { channelHash: 'a'.repeat(32) })

    await vi.waitFor(() => expect(publisher.publish).toHaveBeenCalledOnce())
    expect(emitter.emit).not.toHaveBeenCalled()
  })

  it('超过 4KB 拒绝发布（本地 emit 仍生效）', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const publisher = new FakeRedisClient()
    const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, emitter)

    await bus.start()
    bus.emit('auth.session.revoked', { userId: 'u1', pad: 'x'.repeat(AUTH_BUS_MAX_MESSAGE_BYTES) })

    expect(emitter.emit).toHaveBeenCalledOnce()
    expect(publisher.publish).not.toHaveBeenCalled()
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusPublish)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'failure' },
          value: 1,
        }),
      ]),
    )
  })

  it('重连：第二次 ready 计一次 reconnects 并触发注册回调', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const subscriber = new FakeRedisClient()
    const bus = new TestableBus(new FakeRedisClient(), subscriber, authMetrics, { emit: vi.fn() })

    await bus.start()
    const handler = vi.fn()
    bus.registerReconnectHandler(handler)

    subscriber.emit('ready')
    subscriber.emit('ready')

    await vi.waitFor(() => {
      expect(handler).toHaveBeenCalledOnce()
    })
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusReconnects)).toEqual([
      expect.objectContaining({ value: 1 }),
    ])
  })

  it('aUTH_EVENT_BUS_ENABLED=false：不建连接，本地 emit 照常', async () => {
    process.env.AUTH_EVENT_BUS_ENABLED = 'false'
    const { metricsService, authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const publisher = new FakeRedisClient()
    const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, emitter)

    await bus.start()
    bus.emit('auth.session.revoked', { userId: 'u1' })

    expect(publisher.connect).not.toHaveBeenCalled()
    expect(emitter.emit).toHaveBeenCalledWith('event.auth.session.revoked', { userId: 'u1' })
    expect(bus.isEnabled()).toBe(false)
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusUp)).toEqual([
      expect.objectContaining({ value: 0 }),
    ])
  })
})
