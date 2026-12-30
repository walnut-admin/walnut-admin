import { EventEmitter } from 'node:events'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthMetricsService } from '../../metrics/auth.metrics'
import { AUTH_METRIC_NAMES } from '../../metrics/metrics.const'
import { MetricsService } from '../../metrics/metrics.service'
import {
  normalizePublishTimeoutMs,
  normalizeSocketReconcileIntervalMs,
  resolveAuthEventBusChannel,
  resolveAuthEventBusConfig,
  resolveInstanceId,
  resolveInstanceRole,
  resolveSocketReconcileConfig,
} from '../event-bus.config'
import {
  AUTH_EVENT_BUS_CLOSE_TIMEOUT_MS,
  AUTH_EVENT_BUS_START_MAX_ATTEMPTS,
  AuthEventBusService,
} from '../event-bus.service'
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
  connect = vi.fn(async () => {
    this.isOpen = true
    this.isReady = true
  })
  subscribe = vi.fn(async () => undefined)
  quit = vi.fn(async () => {
    this.isOpen = false
  })
  destroy = vi.fn(() => {
    this.isOpen = false
    this.isReady = false
  })
  publish = vi.fn(async (_channel?: string, _message?: string) => 1)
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

/** 每次 start 都创建全新 client 的测试总线（stop/start 生命周期用例） */
class RestartableBus extends AuthEventBusService {
  readonly publishers: FakeRedisClient[] = []
  readonly subscribers: FakeRedisClient[] = []

  constructor(
    metrics: AuthMetricsService,
    emitter: { emit: ReturnType<typeof vi.fn> } = { emit: vi.fn() },
  ) {
    super(configServiceStub(), metrics, emitter as never)
  }

  protected override async createPublisherClient() {
    const client = new FakeRedisClient()
    client.quit.mockImplementation(async () => {
      client.isOpen = false
      return undefined
    })
    this.publishers.push(client)
    return client as never
  }

  protected override async createSubscriberClient() {
    const client = new FakeRedisClient()
    client.quit.mockImplementation(async () => {
      client.isOpen = false
      return undefined
    })
    this.subscribers.push(client)
    return client as never
  }
}

const ENV_KEYS = ['HOSTNAME', 'APP_CACHE_PREFIX', 'AUTH_EVENT_BUS_ENABLED'] as const

let savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
  }
  process.env.HOSTNAME = 'self-instance'
  Reflect.deleteProperty(process.env, 'AUTH_EVENT_BUS_ENABLED')
  Reflect.deleteProperty(process.env, 'APP_CACHE_PREFIX')
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('事件总线 env / 实例身份解析', () => {
  it('默认：启用、通道带 WALNUT_CACHE 前缀、实例 id 来自 HOSTNAME', () => {
    const config = resolveAuthEventBusConfig({ HOSTNAME: 'api-1' })

    expect(config.enabled).toBe(true)
    expect(config.channel).toBe('WALNUT_CACHE_AUTH_EVENTS_V1')
    expect(config.publishTimeoutMs).toBe(500)
    expect(config.instanceId).toBe('api-1')
    expect(config.role).toBe('api')
  })

  it('通道只由 APP_CACHE_PREFIX 派生；遗留 AUTH_EVENT_BUS_CHANNEL 被忽略', () => {
    expect(resolveAuthEventBusChannel({ APP_CACHE_PREFIX: 'WALNUT_CACHE_IT_abc' })).toBe(
      'WALNUT_CACHE_IT_abc_AUTH_EVENTS_V1',
    )
    expect(
      resolveAuthEventBusChannel({
        APP_CACHE_PREFIX: 'WALNUT_CACHE_IT_abc',
        AUTH_EVENT_BUS_CHANNEL: 'custom.channel',
      }),
    ).toBe('WALNUT_CACHE_IT_abc_AUTH_EVENTS_V1')

    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: 'false' }).enabled).toBe(false)
    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: '0' }).enabled).toBe(false)
    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: 'dirty' }).enabled).toBe(true)
  })

  it('实例标识：HOSTNAME > os.hostname；INSTANCE_ID 已退休被忽略', () => {
    expect(resolveInstanceId({ INSTANCE_ID: 'legacy-id', HOSTNAME: 'host-1' }, 'os-host')).toBe(
      'host-1',
    )
    expect(resolveInstanceId({ INSTANCE_ID: 'legacy-id' }, 'os-host')).toBe('os-host')
    expect(resolveInstanceId({ HOSTNAME: '   ' }, 'os-host')).toBe('os-host')
  })

  it('实例角色按进程入口派生（api / worker / cli）', () => {
    expect(resolveInstanceRole(['node', '/app/dist/apps/api/src/main.js'])).toBe('api')
    expect(resolveInstanceRole(['node', '/app/dist/apps/worker/src/main.js'])).toBe('worker')
    expect(resolveInstanceRole(['node', 'C:\\repo\\apps\\worker\\src\\main.ts'])).toBe('worker')
    expect(resolveInstanceRole(['node', '/app/dist/apps/cli/src/export-openapi.js'])).toBe('cli')
  })

  it('超时 / reconcile 周期：遗留 env 被忽略，只接受有界归一值', () => {
    expect(
      resolveAuthEventBusConfig({ AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS: '120' }).publishTimeoutMs,
    ).toBe(500)
    expect(resolveSocketReconcileConfig({ intervalMs: 1000 }).intervalMs).toBe(60_000)
    expect(resolveSocketReconcileConfig().intervalMs).toBe(60_000)
    expect(normalizePublishTimeoutMs(120)).toBe(120)
    expect(normalizePublishTimeoutMs(0)).toBe(500)
    expect(normalizeSocketReconcileIntervalMs(5000)).toBe(5000)
    expect(normalizeSocketReconcileIntervalMs(3600001)).toBe(60_000)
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
  it('跳过自身发布的消息回波（按信封 id），不误伤同 instanceId 的其他实例', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const emitter = { emit: vi.fn() }
    const publisher = new FakeRedisClient()
    let ownRaw = ''
    publisher.publish.mockImplementation(async (_channel?: string, raw?: string) => {
      ownRaw = raw ?? ''
      return 1
    })
    const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, emitter)
    await bus.start()

    bus.emit('auth.session.revoked', { userId: 'u1' })
    await vi.waitFor(() => expect(ownRaw).not.toBe(''))

    // 本地 emit 已发生；订阅回波按 id 跳过，不重复 emit
    emitter.emit.mockClear()
    bus.handleRawMessage(ownRaw)
    expect(emitter.emit).not.toHaveBeenCalled()
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusReceive)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'self' },
          value: 1,
        }),
      ]),
    )

    // 同一 instanceId（重复 hostname）但非本进程发布的消息必须照常投递
    bus.handleRawMessage(
      JSON.stringify(
        createAuthBusEnvelope(
          'auth.session.revoked',
          { userId: 'u2' },
          { instanceId: 'self-instance' },
        ),
      ),
    )
    expect(emitter.emit).toHaveBeenCalledOnce()
    expect(emitter.emit).toHaveBeenCalledWith('event.auth.session.revoked', { userId: 'u2' })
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
    const { metricsService, authMetrics } = createMetrics()
    const publisher = new FakeRedisClient()
    const publish = deferred<number>()
    publisher.publish.mockImplementation(async () => publish.promise)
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

    // 超时后迟到的 publish 结果被丢弃；settle 掉假 Promise，避免 pending 资源留到文件结束。
    publish.resolve(1)
    await publish.promise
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

describe('事件总线：启动失败清理 / 有界重试 / stop-start 生命周期', () => {
  it('部分失败（publisher 成功、subscriber 失败）：清理已建连接、复位 started，后续 start 可恢复', async () => {
    const { authMetrics } = createMetrics()
    const subscriber = new FakeRedisClient()
    subscriber.isOpen = false
    subscriber.connect.mockRejectedValue(new Error('subscriber down'))
    const publisher = new FakeRedisClient()
    publisher.isOpen = false
    const bus = new TestableBus(publisher, subscriber, authMetrics, { emit: vi.fn() })

    await bus.start()

    expect(publisher.connect).toHaveBeenCalledTimes(AUTH_EVENT_BUS_START_MAX_ATTEMPTS)
    // 有界重试：最多 N 次尝试（每次失败都清理 publisher 连接）
    expect(subscriber.connect).toHaveBeenCalledTimes(AUTH_EVENT_BUS_START_MAX_ATTEMPTS)
    expect(publisher.quit).toHaveBeenCalledTimes(AUTH_EVENT_BUS_START_MAX_ATTEMPTS)
    expect(publisher.isOpen).toBe(false)
    expect(bus.isUp()).toBe(false)

    // 模拟 Redis 恢复：再次 start() 必须真正重连（修复前 started 卡死直接 return）
    publisher.isOpen = false
    publisher.connect.mockClear()
    subscriber.connect.mockClear()
    subscriber.connect.mockImplementation(async () => {
      subscriber.isOpen = true
      subscriber.isReady = true
    })
    await bus.start()

    expect(publisher.connect).toHaveBeenCalledOnce()
    expect(subscriber.connect).toHaveBeenCalledOnce()
    expect(bus.isUp()).toBe(true)
  })

  it('connect 挂起时有界超时并清理（不会无限阻塞启动）', async () => {
    vi.useFakeTimers()
    try {
      const { authMetrics } = createMetrics()
      const publisher = new FakeRedisClient()
      publisher.isOpen = false
      const connect = deferred<void>()
      publisher.connect.mockImplementation(async () => connect.promise)
      const bus = new TestableBus(publisher, new FakeRedisClient(), authMetrics, {
        emit: vi.fn(),
      })

      const started = bus.start()
      await vi.advanceTimersByTimeAsync(30_000)
      await started

      expect(publisher.connect).toHaveBeenCalled()
      expect(bus.isUp()).toBe(false)

      connect.resolve(undefined)
      await connect.promise
    } finally {
      vi.useRealTimers()
    }
  })

  it('stop/start 后注册的重连回调仍保留，并在重启后的 ready 触发', async () => {
    const { metricsService, authMetrics } = createMetrics()
    const bus = new RestartableBus(authMetrics)
    const handler = vi.fn()

    bus.registerReconnectHandler(handler)
    await bus.start()
    expect(bus.subscribers).toHaveLength(1)
    // 首次 ready：只记录 readyOnce，不算重连
    bus.subscribers[0]!.emit('ready')
    expect(handler).not.toHaveBeenCalled()

    await bus.stop()
    expect(bus.subscribers[0]?.isOpen).toBe(false)
    await bus.start()
    expect(bus.subscribers).toHaveLength(2)

    // readyOnce 在 stop 后保留（进程曾 ready 过）：重启后的 ready 按重连处理
    bus.subscribers[1]!.emit('ready')
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    expect(await metricValues(metricsService, AUTH_METRIC_NAMES.eventBusReconnects)).toEqual([
      expect.objectContaining({ value: 1 }),
    ])
  })
})

/** 每次 start 都按工厂创建客户端的测试总线（用于 stop/start 竞争与关闭超时用例） */
class FactoryBus extends AuthEventBusService {
  readonly publishers: FakeRedisClient[] = []
  readonly subscribers: FakeRedisClient[] = []

  constructor(
    private readonly makePublisher: () => FakeRedisClient,
    private readonly makeSubscriber: () => FakeRedisClient,
    metrics: AuthMetricsService,
  ) {
    super(configServiceStub(), metrics, { emit: vi.fn() } as never)
  }

  protected override async createPublisherClient() {
    const client = this.makePublisher()
    this.publishers.push(client)
    return client as never
  }

  protected override async createSubscriberClient() {
    const client = this.makeSubscriber()
    this.subscribers.push(client)
    return client as never
  }
}

function deferredSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/** 可手动 settle 的 Promise（带值）：用于「挂起的假客户端」用例，断言后把它收尾。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function deadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let settleTimeout: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((resolve, reject) => {
        settleTimeout = () => resolve(undefined as never)
        timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms}ms`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    // 胜出方先 settle 时，被 clearTimeout 的超时 Promise 也必须显式收掉（连同 race 的 reaction）。
    settleTimeout?.()
  }
}

describe('事件总线：stop 竞争 / 有界关闭', () => {
  it('stop 与进行中的 subscriber connect 竞争：晚到的成功 connect 不泄漏订阅者', async () => {
    const { authMetrics } = createMetrics()
    const publisher = new FakeRedisClient()
    const subscriber = new FakeRedisClient()
    subscriber.isOpen = false
    subscriber.isReady = false
    let resolveConnect: (() => void) | undefined
    const connectStarted = deferredSignal()
    subscriber.connect.mockImplementation(
      async () =>
        new Promise<undefined>((resolve) => {
          resolveConnect = () => {
            subscriber.isOpen = true
            subscriber.isReady = true
            resolve(undefined)
          }
          connectStarted.resolve()
        }),
    )
    const bus = new TestableBus(publisher, subscriber, authMetrics, { emit: vi.fn() })

    const started = bus.start()
    await connectStarted.promise
    await bus.stop()
    resolveConnect?.()
    await started

    expect(bus.isUp()).toBe(false)
    expect(subscriber.subscribe).not.toHaveBeenCalled()
    expect(subscriber.isOpen).toBe(false)
    expect(subscriber.isReady).toBe(false)
    expect(
      subscriber.quit.mock.calls.length + subscriber.destroy.mock.calls.length,
    ).toBeGreaterThan(0)
  })

  it('stop 与进行中的 subscribe 竞争：晚到的成功订阅被销毁，不进入总线', async () => {
    const { authMetrics } = createMetrics()
    const publisher = new FakeRedisClient()
    const subscriber = new FakeRedisClient()
    subscriber.isOpen = false
    subscriber.isReady = false
    subscriber.connect.mockImplementation(async () => {
      subscriber.isOpen = true
      subscriber.isReady = true
    })
    let resolveSubscribe: (() => void) | undefined
    const subscribeStarted = deferredSignal()
    subscriber.subscribe.mockImplementation(
      async () =>
        new Promise<undefined>((resolve) => {
          resolveSubscribe = () => resolve(undefined)
          subscribeStarted.resolve()
        }),
    )
    const bus = new TestableBus(publisher, subscriber, authMetrics, { emit: vi.fn() })

    const started = bus.start()
    await subscribeStarted.promise
    await bus.stop()
    resolveSubscribe?.()
    await started

    expect(bus.isUp()).toBe(false)
    expect(subscriber.isOpen).toBe(false)
    expect(subscriber.destroy).toHaveBeenCalled()
  })

  it('stop 与进行中的 publisher connect 竞争：后续不建 subscriber，publisher 被关闭', async () => {
    const { authMetrics } = createMetrics()
    const publisher = new FakeRedisClient()
    publisher.isOpen = false
    publisher.isReady = false
    let resolveConnect: (() => void) | undefined
    const connectStarted = deferredSignal()
    publisher.connect.mockImplementation(
      async () =>
        new Promise<undefined>((resolve) => {
          resolveConnect = () => {
            publisher.isOpen = true
            publisher.isReady = true
            resolve(undefined)
          }
          connectStarted.resolve()
        }),
    )
    const subscriber = new FakeRedisClient()
    const bus = new TestableBus(publisher, subscriber, authMetrics, { emit: vi.fn() })

    const started = bus.start()
    await connectStarted.promise
    await bus.stop()
    resolveConnect?.()
    await started

    expect(subscriber.connect).not.toHaveBeenCalled()
    expect(subscriber.subscribe).not.toHaveBeenCalled()
    expect(publisher.isOpen).toBe(false)
    expect(publisher.quit.mock.calls.length + publisher.destroy.mock.calls.length).toBeGreaterThan(
      0,
    )
  })

  it('stop 后立即 start（旧 connect 仍在途）：旧流程收手，不破坏新连接', async () => {
    const { authMetrics } = createMetrics()
    const oldPublisher = new FakeRedisClient()
    const oldSubscriber = new FakeRedisClient()
    oldSubscriber.isOpen = false
    oldSubscriber.isReady = false
    let resolveOldConnect: (() => void) | undefined
    const oldConnectStarted = deferredSignal()
    oldSubscriber.connect.mockImplementation(
      async () =>
        new Promise<undefined>((resolve) => {
          resolveOldConnect = () => {
            oldSubscriber.isOpen = true
            oldSubscriber.isReady = true
            resolve(undefined)
          }
          oldConnectStarted.resolve()
        }),
    )
    const newPublisher = new FakeRedisClient()
    const newSubscriber = new FakeRedisClient()

    const bus = new FactoryBus(
      () => (bus.publishers.length === 0 ? oldPublisher : newPublisher),
      () => (bus.subscribers.length === 0 ? oldSubscriber : newSubscriber),
      authMetrics,
    )

    const oldStart = bus.start()
    await oldConnectStarted.promise
    await bus.stop()
    await bus.start()
    expect(bus.isUp()).toBe(true)
    expect(newSubscriber.subscribe).toHaveBeenCalledOnce()

    resolveOldConnect?.()
    await oldStart

    // 旧连接已销毁；新订阅者保持连接且总线仍然 up
    expect(oldSubscriber.subscribe).not.toHaveBeenCalled()
    expect(oldSubscriber.isOpen).toBe(false)
    expect(newSubscriber.isOpen).toBe(true)
    expect(newSubscriber.quit).not.toHaveBeenCalled()
    expect(newSubscriber.destroy).not.toHaveBeenCalled()
    expect(bus.isUp()).toBe(true)
  })

  it('重连中（isOpen=true, isReady=false）：stop 不 await quit，直接 destroy 并返回', async () => {
    const { authMetrics } = createMetrics()
    const publisher = new FakeRedisClient()
    const subscriber = new FakeRedisClient()
    subscriber.quit.mockImplementation(async () => new Promise<void>(() => undefined))
    const bus = new TestableBus(publisher, subscriber, authMetrics, { emit: vi.fn() })
    await bus.start()

    // 模拟连接已断、正在重连：isOpen 仍 true（client 未关闭）但 isReady=false
    subscriber.isReady = false
    subscriber.isOpen = true

    await deadline(bus.stop(), 500, 'bus.stop(reconnecting)')

    expect(subscriber.quit).not.toHaveBeenCalled()
    expect(subscriber.destroy).toHaveBeenCalled()
    expect(bus.isUp()).toBe(false)
  })

  it('ready 但 quit 挂起：stop 有界超时后 destroy，不永久挂起', async () => {
    vi.useFakeTimers()
    try {
      const { authMetrics } = createMetrics()
      const publisher = new FakeRedisClient()
      const subscriber = new FakeRedisClient()
      const quit = deferred<void>()
      subscriber.quit.mockImplementation(async () => quit.promise)
      const bus = new TestableBus(publisher, subscriber, authMetrics, { emit: vi.fn() })
      await bus.start()

      const stopping = bus.stop()
      const settled = expect(stopping).resolves.toBeUndefined()
      await vi.advanceTimersByTimeAsync(AUTH_EVENT_BUS_CLOSE_TIMEOUT_MS)
      await settled

      expect(subscriber.quit).toHaveBeenCalledOnce()
      expect(subscriber.destroy).toHaveBeenCalled()

      // 被超时放弃的 QUIT 迟到返回也不改变已 destroy 的事实；settle 掉假 Promise 收尾。
      quit.resolve()
      await quit.promise
    } finally {
      vi.useRealTimers()
    }
  })
})
