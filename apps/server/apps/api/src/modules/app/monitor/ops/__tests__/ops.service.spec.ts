import type { AppTechRedisService } from '@walnut-server/cache'
import type { DataSource } from 'typeorm'
import { AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { describe, expect, it, vi } from 'vitest'
import { MONITOR_OPS_SIGNAL_KEYS } from '../ops.const'
import { AppMonitorOpsService } from '../ops.service'

/**
 * 运维总览聚合（`AppMonitorOpsService`）单测：
 * 真实 `MetricsService` + `AuthMetricsService` registry 走一遍端到端投影；畸形 registry 数据用
 * fake `getMetricsAsJSON` 打防御分支；PG/Redis 用可编排的 fake（成功 / 抛错 / 挂起超时）。
 * 断言重点：缓存 + 单飞、白名单投影、行数截断、降级不泄 message、无 PII / hostname / secret。
 */

const TTL_MS = 10_000
const PROBE_TIMEOUT_MS = 1_200
const START_AT = 1_800_000_000_000

interface IHarnessOptions {
  /** 用真实 registry 时传入；缺省用 fake getMetricsAsJSON */
  metrics?: MetricsService
  getMetricsAsJSON?: () => Promise<unknown>
  pgQuery?: (sql: string) => Promise<unknown>
  redisPing?: () => Promise<unknown>
  ttlMs?: number
  probeTimeoutMs?: number
}

function createHarness(options: IHarnessOptions = {}) {
  const clock = { now: START_AT }
  const pgQuery = vi.fn(options.pgQuery ?? (async () => [{ '?column?': 1 }]))
  const redisPing = vi.fn(options.redisPing ?? (async () => 'PONG'))
  const getMetricsAsJSON = vi.fn(options.getMetricsAsJSON ?? (async () => []))
  const metrics =
    options.metrics ??
    ({
      getRegistry: () => ({ getMetricsAsJSON }),
    } as unknown as MetricsService)
  const pg = { query: pgQuery } as unknown as DataSource
  const redis = {
    getClient: () => ({ ping: redisPing }),
  } as unknown as AppTechRedisService

  const service = new AppMonitorOpsService(metrics, pg, redis, {
    now: () => clock.now,
    ttlMs: options.ttlMs ?? TTL_MS,
    probeTimeoutMs: options.probeTimeoutMs ?? PROBE_TIMEOUT_MS,
  })

  return {
    service,
    pgQuery,
    redisPing,
    getMetricsAsJSON,
    getMetricsAsJSONCalls: () => getMetricsAsJSON.mock.calls.length,
    advance: (ms: number) => {
      clock.now += ms
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function sortedKeys(value: object): string[] {
  return Object.keys(value).sort()
}

/** 禁用敏感字段的深搜：响应 JSON 中不得出现这些名字（值层面的泄漏另按具体用例断言） */
const FORBIDDEN_KEYS = [
  'hostname',
  'worker_instance',
  'workerInstance',
  'email',
  'phone',
  'userId',
  'user_id',
  'deviceId',
  'device_id',
  'sessionId',
  'session_id',
  'jti',
  'accessToken',
  'refreshToken',
  'password',
  'secret',
  'authorization',
  'ip',
] as const

function expectNoSensitiveKeys(payload: unknown): void {
  const json = JSON.stringify(payload)
  for (const key of FORBIDDEN_KEYS) {
    // 只按「键名」判：`method: 'password'` 是受控登录方式枚举值（合法），不是 password 字段
    expect(json, `response must not contain key "${key}"`).not.toMatch(new RegExp(`"${key}"\\s*:`))
  }
}

describe('appMonitorOpsService：真实 registry 聚合与白名单投影', () => {
  it('首请求聚合真实 Auth 指标：固定 key 形状、健康 up、worker 心跳只留 role、无 hostname/PII', async () => {
    const metrics = new MetricsService()
    const authMetrics = new AuthMetricsService(metrics)

    authMetrics.recordSignRequest({
      version: '2',
      clientType: 'admin-web',
      result: 'success',
      reason: 'ok',
    })
    authMetrics.recordSignRequest({
      version: '2',
      clientType: 'admin-web',
      result: 'success',
      reason: 'ok',
    })
    authMetrics.recordSignRequest({
      version: '3',
      clientType: 'admin-web',
      result: 'rejected',
      reason: 'nonce_replay',
    })
    authMetrics.recordSignResponse('signed')
    authMetrics.recordSignResponse('error')
    authMetrics.recordSessionKeyEvent({ action: 'register', result: 'success', reason: 'ok' })
    authMetrics.recordLoginAttempt({
      method: 'password',
      realm: 'admin',
      clientType: 'admin-web',
      success: true,
    })
    authMetrics.recordMfaVerify({
      realm: 'admin',
      clientType: 'admin-web',
      factor: 'totp',
      success: false,
    })
    authMetrics.recordSecurityError({ code: 40120, scope: 'http' })
    authMetrics.setActiveSessions({ realm: 'admin', clientType: 'admin-web' }, 3)
    authMetrics.setEventBusUp(true)
    // 真实实现里 worker_instance = HOSTNAME / os.hostname()；此处刻意用一个可识别的“主机名”
    authMetrics.setWorkerHeartbeat({
      workerInstance: 'host-secret-01.internal',
      role: 'worker',
      timestampSeconds: 1_800_000_000,
    })
    authMetrics.setWorkerHeartbeat({
      workerInstance: 'host-secret-02.internal',
      role: 'worker',
      timestampSeconds: 1_800_000_050,
    })

    const harness = createHarness({ metrics })
    const overview = await harness.service.getOverview()

    expect(sortedKeys(overview)).toEqual([
      'cached',
      'cachedUntil',
      'generatedAt',
      'health',
      'instance',
      'process',
      'signals',
      'truncatedSignals',
    ])
    expect(sortedKeys(overview.signals)).toEqual([...MONITOR_OPS_SIGNAL_KEYS].sort())
    expect(overview.cached).toBe(false)
    expect(overview.generatedAt).toBe(new Date(START_AT).toISOString())
    expect(overview.cachedUntil).toBe(new Date(START_AT + TTL_MS).toISOString())
    expect(overview.truncatedSignals).toEqual([])

    expect(overview.health.status).toBe('ok')
    expect(overview.health.pg).toBe('up')
    expect(overview.health.redis).toBe('up')
    expect(overview.health.latencyMs.pg).toBeTypeOf('number')
    expect(overview.health.latencyMs.redis).toBeTypeOf('number')
    expect(overview.health.latencyMs.pg).toBeGreaterThanOrEqual(0)
    expect(overview.health.latencyMs.redis).toBeGreaterThanOrEqual(0)

    expect(['development', 'production', 'stage', 'test', 'unknown']).toContain(
      overview.instance.env,
    )
    expect(overview.instance.node).toBe(process.version)
    expect(overview.instance.uptimeSec).toBeGreaterThanOrEqual(0)
    expect(overview.process.rssBytes).toBeGreaterThan(0)
    expect(overview.process.heapUsedBytes).toBeGreaterThan(0)
    expect(overview.process.heapTotalBytes).toBeGreaterThanOrEqual(overview.process.heapUsedBytes)

    expect(overview.signals.signRequests).toEqual([
      {
        labels: {
          version: '2',
          client_type: 'admin-web',
          result: 'success',
          reason: 'ok',
        },
        value: 2,
      },
      {
        labels: {
          version: '3',
          client_type: 'admin-web',
          result: 'rejected',
          reason: 'nonce_replay',
        },
        value: 1,
      },
    ])
    expect(overview.signals.signResponses).toEqual([
      { labels: { result: 'error' }, value: 1 },
      { labels: { result: 'signed' }, value: 1 },
    ])
    expect(overview.signals.sessionKeyEvents).toEqual([
      { labels: { action: 'register', result: 'success', reason: 'ok' }, value: 1 },
    ])
    expect(overview.signals.loginAttempts).toEqual([
      {
        labels: { method: 'password', realm: 'admin', client_type: 'admin-web', result: 'success' },
        value: 1,
      },
    ])
    expect(overview.signals.mfaVerify).toEqual([
      {
        labels: { realm: 'admin', client_type: 'admin-web', factor: 'totp', result: 'failure' },
        value: 1,
      },
    ])
    expect(overview.signals.securityErrors).toEqual([
      { labels: { code: '40120', scope: 'http' }, value: 1 },
    ])
    expect(overview.signals.sessionsActive).toEqual([
      { labels: { realm: 'admin', client_type: 'admin-web' }, value: 3 },
    ])
    expect(overview.signals.eventBusUp).toEqual([{ labels: {}, value: 1 }])

    // 固定任务集预置的 cleanup 指标（全部 value=0）会以白名单行出现
    expect(overview.signals.cleanupConsecutiveFailures.length).toBeGreaterThan(0)
    for (const row of overview.signals.cleanupConsecutiveFailures) {
      expect(Object.keys(row.labels)).toEqual(['cleanup_job'])
      expect(row.value).toBe(0)
    }

    // workerHeartbeat：两个 hostname 同 role → 合并为一行，timestamp 取最大；hostname 绝不出现
    expect(overview.signals.workerHeartbeat).toEqual([
      { labels: { role: 'worker' }, value: 1_800_000_050 },
    ])

    const json = JSON.stringify(overview)
    expect(json).not.toContain('host-secret-01')
    expect(json).not.toContain('host-secret-02')
    expectNoSensitiveKeys(overview)
    // 未在白名单里的 auth 指标（如 rtReuse）即便有数据也不出现
    expect(json).not.toContain('rt_reuse')
  })
})

describe('appMonitorOpsService：10s 缓存 + 单飞', () => {
  it('缓存 TTL 内复用同一 generatedAt 且标 cached；到期后重新聚合', async () => {
    const harness = createHarness({ getMetricsAsJSON: async () => [] })

    const first = await harness.service.getOverview()
    expect(first.cached).toBe(false)
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)
    expect(harness.redisPing).toHaveBeenCalledTimes(1)
    expect(harness.getMetricsAsJSONCalls()).toBe(1)

    harness.advance(1_000)
    const second = await harness.service.getOverview()
    expect(second.cached).toBe(true)
    expect(second.generatedAt).toBe(first.generatedAt)
    expect(second.cachedUntil).toBe(first.cachedUntil)
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)
    expect(harness.getMetricsAsJSONCalls()).toBe(1)

    harness.advance(TTL_MS - 1_001)
    const stillCached = await harness.service.getOverview()
    expect(stillCached.cached).toBe(true)
    expect(stillCached.generatedAt).toBe(first.generatedAt)
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)

    // 恰好到期（now === expiresAt）即重新聚合
    harness.advance(1)
    const third = await harness.service.getOverview()
    expect(third.cached).toBe(false)
    expect(third.generatedAt).not.toBe(first.generatedAt)
    expect(harness.pgQuery).toHaveBeenCalledTimes(2)
    expect(harness.redisPing).toHaveBeenCalledTimes(2)
    expect(harness.getMetricsAsJSONCalls()).toBe(2)
  })

  it('并发首请求单飞：N 个并发只聚合一次（PG / Redis / registry 各一次），随后命中缓存', async () => {
    const gate = deferred<void>()
    const harness = createHarness({
      pgQuery: async () => {
        await gate.promise
        return [{ '?column?': 1 }]
      },
    })

    const p1 = harness.service.getOverview()
    const p2 = harness.service.getOverview()
    const p3 = harness.service.getOverview()

    // 等待聚合真正发起（PG 的 deferred 未放行时，三个调用已共享同一个 in-flight）
    await Promise.resolve()
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)
    expect(harness.redisPing).toHaveBeenCalledTimes(1)
    expect(harness.getMetricsAsJSONCalls()).toBe(1)

    gate.resolve()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])

    expect(r1.generatedAt).toBe(r2.generatedAt)
    expect(r2.generatedAt).toBe(r3.generatedAt)
    expect(r1.cached).toBe(false)
    expect(r2.cached).toBe(false)
    expect(r3.cached).toBe(false)
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)
    expect(harness.redisPing).toHaveBeenCalledTimes(1)
    expect(harness.getMetricsAsJSONCalls()).toBe(1)

    const after = await harness.service.getOverview()
    expect(after.cached).toBe(true)
    expect(after.generatedAt).toBe(r1.generatedAt)
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)
  })

  it('不同 service 实例的缓存互不共享（进程内 per-instance 快照）', async () => {
    const a = createHarness()
    const b = createHarness()
    await a.service.getOverview()
    const first = await b.service.getOverview()
    expect(first.cached).toBe(false)
    expect(a.pgQuery).toHaveBeenCalledTimes(1)
    expect(b.pgQuery).toHaveBeenCalledTimes(1)
  })
})

describe('appMonitorOpsService：PG / Redis 降级（不泄 message）', () => {
  it('pg 抛错（含连接串 / 口令）→ pg down / degraded / 延迟 null；Redis 仍 up；响应无异常信息', async () => {
    const harness = createHarness({
      pgQuery: async () => {
        throw new Error('connect ECONNREFUSED 10.20.30.40:5432 password=super-secret-pw')
      },
    })

    const overview = await harness.service.getOverview()

    expect(overview.health.status).toBe('degraded')
    expect(overview.health.pg).toBe('down')
    expect(overview.health.redis).toBe('up')
    expect(overview.health.latencyMs.pg).toBeNull()
    expect(overview.health.latencyMs.redis).toBeTypeOf('number')
    expect(harness.pgQuery).toHaveBeenCalledWith('SELECT 1')
    expect(harness.redisPing).toHaveBeenCalledTimes(1)

    const json = JSON.stringify(overview)
    expect(json).not.toContain('ECONNREFUSED')
    expect(json).not.toContain('10.20.30.40')
    expect(json).not.toContain('super-secret-pw')
    expect(json).not.toContain('password=')
    expectNoSensitiveKeys(overview)

    // 降级快照同样缓存 10s：后续请求不再打 PG
    harness.advance(1_000)
    const cached = await harness.service.getOverview()
    expect(cached.cached).toBe(true)
    expect(cached.health.status).toBe('degraded')
    expect(harness.pgQuery).toHaveBeenCalledTimes(1)
  })

  it('redis 抛错 → redis down / degraded；PG 仍 up', async () => {
    const harness = createHarness({
      redisPing: async () => {
        // 夹具：用普通文本写「口令 + 主机」，不写 credential-uri 字面量（避免 source-secret 扫描误报）
        throw new Error('WRONGPASS redis auth failed password=redis-secret host=10.0.0.8')
      },
    })

    const overview = await harness.service.getOverview()

    expect(overview.health.status).toBe('degraded')
    expect(overview.health.pg).toBe('up')
    expect(overview.health.redis).toBe('down')
    expect(overview.health.latencyMs.pg).toBeTypeOf('number')
    expect(overview.health.latencyMs.redis).toBeNull()
    const json = JSON.stringify(overview)
    expect(json).not.toContain('WRONGPASS')
    expect(json).not.toContain('redis-secret')
    expect(json).not.toContain('10.0.0.8')
  })

  it('pg 与 redis 同时抛错 → 两者 down、仍正常返回固定形状', async () => {
    const harness = createHarness({
      pgQuery: async () => {
        throw new Error('pg boom')
      },
      redisPing: async () => {
        throw new Error('redis boom')
      },
    })

    const overview = await harness.service.getOverview()

    expect(overview.health).toEqual({
      status: 'degraded',
      pg: 'down',
      redis: 'down',
      latencyMs: { pg: null, redis: null },
    })
    expect(overview.signals).toBeDefined()
    expect(sortedKeys(overview.signals)).toEqual([...MONITOR_OPS_SIGNAL_KEYS].sort())
    expect(JSON.stringify(overview)).not.toContain('boom')
  })

  it('pg 探活挂起 → 超时后只置 pg down（不无限等待；Redis 结果照常）', async () => {
    const neverSettles = new Promise<never>(() => {})
    const harness = createHarness({
      pgQuery: async () => {
        await neverSettles
      },
      probeTimeoutMs: 25,
    })

    const startedAt = Date.now()
    const overview = await harness.service.getOverview()
    const elapsedMs = Date.now() - startedAt

    expect(overview.health.status).toBe('degraded')
    expect(overview.health.pg).toBe('down')
    expect(overview.health.redis).toBe('up')
    expect(overview.health.latencyMs.pg).toBeNull()
    expect(overview.health.latencyMs.redis).toBeTypeOf('number')
    expect(elapsedMs).toBeLessThan(5_000)
  })

  it('redis 探活挂起 → 超时后只置 redis down', async () => {
    const neverSettles = new Promise<never>(() => {})
    const harness = createHarness({
      redisPing: async () => {
        await neverSettles
      },
      probeTimeoutMs: 25,
    })

    const overview = await harness.service.getOverview()

    expect(overview.health.status).toBe('degraded')
    expect(overview.health.pg).toBe('up')
    expect(overview.health.redis).toBe('down')
    expect(overview.health.latencyMs.redis).toBeNull()
  })
})

describe('appMonitorOpsService：metrics registry 防御（缺项 / 未知标签 / 非法值 / 截断）', () => {
  it('缺项 → 空数组；未知标签 / 非数字 / 畸形行整行丢弃；非白名单指标不进响应', async () => {
    const longValue = 'y'.repeat(65)
    const harness = createHarness({
      getMetricsAsJSON: async () => [
        {
          name: 'walnut_auth_sign_requests_total',
          values: [
            {
              labels: { version: '2', client_type: 'admin-web', result: 'success', reason: 'ok' },
              value: 4,
            },
            // 未知标签键 → 整行丢弃
            { labels: { version: '2', user_id: 'u-secret-123' }, value: 9 },
            // 非数字 value → 丢弃
            { labels: { result: 'signed' }, value: '10' },
            { labels: { result: 'signed' }, value: Number.NaN },
            { labels: { result: 'signed' }, value: Infinity },
            // labels 非对象 / 行非对象 → 丢弃
            { labels: ['x'], value: 1 },
            null,
            'not-a-row',
            // 标签值超长 / 含控制字符 → 丢弃
            { labels: { version: longValue, result: 'success' }, value: 1 },
            { labels: { version: '2\n1', result: 'success' }, value: 1 },
          ],
        },
        {
          // 未知指标名（不在固定白名单）→ 整个忽略
          name: 'walnut_auth_rt_reuse_total',
          values: [{ labels: { client_type: 'admin-web' }, value: 99 }],
        },
        {
          // 缺 values 的畸形 metric → 忽略
          name: 'walnut_auth_login_attempts_total',
        },
        // 白名单内但无数据的指标（signResponses 等）→ 空数组
      ],
    })

    const overview = await harness.service.getOverview()

    expect(sortedKeys(overview.signals)).toEqual([...MONITOR_OPS_SIGNAL_KEYS].sort())
    expect(overview.signals.signRequests).toEqual([
      {
        labels: { version: '2', client_type: 'admin-web', result: 'success', reason: 'ok' },
        value: 4,
      },
    ])
    expect(overview.signals.signResponses).toEqual([])
    expect(overview.signals.loginAttempts).toEqual([])
    expect(overview.signals.eventBusUp).toEqual([])

    const json = JSON.stringify(overview)
    expect(json).not.toContain('u-secret-123')
    expect(json).not.toContain(longValue)
    expect(json).not.toContain('rt_reuse')
    // 非白名单指标的 value=99 不出现（只按 JSON 值形态判，避免与随机内存数字里的 "99" 误撞）
    expect(json).not.toContain('"value":99')
  })

  it('数值 value 归一为四舍五入后的有限整数', async () => {
    const harness = createHarness({
      getMetricsAsJSON: async () => [
        {
          name: 'walnut_auth_login_attempts_total',
          values: [
            {
              labels: {
                method: 'password',
                realm: 'admin',
                client_type: 'admin-web',
                result: 'failure',
              },
              value: 2.6,
            },
            {
              labels: {
                method: 'password',
                realm: 'admin',
                client_type: 'admin-web',
                result: 'success',
              },
              value: 1.6,
            },
          ],
        },
      ],
    })

    const overview = await harness.service.getOverview()
    expect(overview.signals.loginAttempts.map((row) => row.value)).toEqual([3, 2])
  })

  it('单指标超过 50 行 → 按标签顺序截断到 50 行并登记 truncatedSignals', async () => {
    const values = Array.from({ length: 60 }, (_item, index) => ({
      labels: {
        version: '2',
        client_type: 'admin-web',
        result: 'rejected',
        reason: `r${String(index).padStart(2, '0')}`,
      },
      value: index + 1,
    }))

    const harness = createHarness({
      getMetricsAsJSON: async () => [
        { name: 'walnut_auth_sign_requests_total', values },
        {
          name: 'walnut_auth_sign_responses_total',
          values: [{ labels: { result: 'signed' }, value: 7 }],
        },
      ],
    })

    const overview = await harness.service.getOverview()

    expect(overview.signals.signRequests).toHaveLength(50)
    expect(overview.signals.signRequests[0]?.labels.reason).toBe('r00')
    expect(overview.signals.signRequests[49]?.labels.reason).toBe('r49')
    expect(overview.signals.signRequests.some((row) => row.labels.reason === 'r59')).toBe(false)
    expect(overview.truncatedSignals).toEqual(['signRequests'])
    // 其他指标不受影响
    expect(overview.signals.signResponses).toEqual([{ labels: { result: 'signed' }, value: 7 }])
    expect(JSON.stringify(overview)).not.toContain('r50')
  })

  it('workerHeartbeat：仅暴露 role 并按 role 取最大心跳；worker_instance 永不出现', async () => {
    const harness = createHarness({
      getMetricsAsJSON: async () => [
        {
          name: 'walnut_auth_worker_heartbeat_timestamp_seconds',
          values: [
            { labels: { worker_instance: 'node-a.secret', role: 'worker' }, value: 100 },
            { labels: { worker_instance: 'node-b.secret', role: 'worker' }, value: 250 },
            { labels: { worker_instance: 'node-c.secret', role: 'api' }, value: 180 },
          ],
        },
      ],
    })

    const overview = await harness.service.getOverview()

    expect(overview.signals.workerHeartbeat).toEqual([
      { labels: { role: 'api' }, value: 180 },
      { labels: { role: 'worker' }, value: 250 },
    ])
    const json = JSON.stringify(overview)
    expect(json).not.toContain('worker_instance')
    expect(json).not.toContain('node-a.secret')
    expect(json).not.toContain('node-b.secret')
    expect(json).not.toContain('node-c.secret')
  })

  it('registry 读取抛错 → signals 空数组、健康读数照常、不泄异常 message', async () => {
    const harness = createHarness({
      getMetricsAsJSON: async () => {
        throw new Error('registry exploded: token=top-secret')
      },
    })

    const overview = await harness.service.getOverview()

    expect(overview.health.status).toBe('ok')
    expect(overview.signals).toBeDefined()
    for (const key of MONITOR_OPS_SIGNAL_KEYS) {
      expect(overview.signals[key]).toEqual([])
    }
    expect(JSON.stringify(overview)).not.toContain('registry exploded')
    expect(JSON.stringify(overview)).not.toContain('top-secret')
  })

  it('顶层意外（时钟读取抛错）→ 最小 degraded 快照，形状不变、无异常 message', async () => {
    const clock = { now: START_AT }
    let calls = 0
    const now = () => {
      calls += 1
      if (calls > 1) throw new Error('clock exploded: super-secret-value')
      return clock.now
    }
    const pgQuery = vi.fn(async () => [{ '?column?': 1 }])
    const redisPing = vi.fn(async () => 'PONG')
    const service = new AppMonitorOpsService(
      { getRegistry: () => ({ getMetricsAsJSON: async () => [] }) } as unknown as MetricsService,
      { query: pgQuery } as unknown as DataSource,
      { getClient: () => ({ ping: redisPing }) } as unknown as AppTechRedisService,
      { now, ttlMs: TTL_MS, probeTimeoutMs: PROBE_TIMEOUT_MS },
    )

    const overview = await service.getOverview()

    expect(sortedKeys(overview)).toEqual([
      'cached',
      'cachedUntil',
      'generatedAt',
      'health',
      'instance',
      'process',
      'signals',
      'truncatedSignals',
    ])
    expect(overview.cached).toBe(false)
    expect(overview.health).toEqual({
      status: 'degraded',
      pg: 'down',
      redis: 'down',
      latencyMs: { pg: null, redis: null },
    })
    for (const key of MONITOR_OPS_SIGNAL_KEYS) {
      expect(overview.signals[key]).toEqual([])
    }
    expect(overview.truncatedSignals).toEqual([])
    expect(JSON.stringify(overview)).not.toContain('clock exploded')
    expect(JSON.stringify(overview)).not.toContain('super-secret-value')
  })
})
