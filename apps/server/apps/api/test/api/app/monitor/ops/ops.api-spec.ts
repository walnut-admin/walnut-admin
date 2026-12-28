import type { NestExpressApplication } from '@nestjs/platform-express'
import type { AccountMatrix, MatrixAccount } from '../../../helpers/account-matrix'
import process from 'node:process'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanupAccountMatrix,
  loginMatrixAccount,
  seedAccountMatrix,
} from '../../../helpers/account-matrix'
import { bodyOf, expectOk, WalnutApiClient } from '../../../helpers/api-client'
import { createApiApp } from '../../../helpers/create-api-app'

/**
 * Round12 / task-97：`GET /app/monitor/ops/overview` 真实 HTTP 全链（隔离 PG + Redis）。
 * - root / developer 20000；admin 40106（角色门先于权限门）；visitor 40105；匿名 40101。
 * - 固定 key 快照 + 字段白名单：无 hostname / worker_instance / IP / PII / 异常 message。
 * - Cache-Control: no-store；连续请求 generatedAt 相同、cached false → true；已验签会话响应带 v3 X-Response-Sign。
 * - 无写路由：POST / PUT / PATCH / DELETE → 40400（Nest 未命中路由的既有口径）。
 */

const OVERVIEW_PATH = '/app/monitor/ops/overview'

/** 与 server `IMonitorOpsOverview` 对齐的 wire 形状（只用于本 spec 断言） */
interface OpsMetricRow {
  labels: Record<string, string>
  value: number
}

interface OpsOverviewData {
  generatedAt: string
  cachedUntil: string
  cached: boolean
  instance: { env: string; node: string; uptimeSec: number }
  health: {
    status: 'ok' | 'degraded'
    pg: 'up' | 'down'
    redis: 'up' | 'down'
    latencyMs: { pg: number | null; redis: number | null }
  }
  process: {
    rssBytes: number
    heapUsedBytes: number
    heapTotalBytes: number
    loadAvg1m: number | null
  }
  signals: Record<string, OpsMetricRow[]>
  truncatedSignals: string[]
}

function sortedKeys(value: object): string[] {
  return Object.keys(value).sort()
}

/** 禁止字段的「键名」深搜（值层面的受控枚举如 method=password 不算泄漏） */
function expectNoSensitiveKeys(payload: unknown): void {
  const json = JSON.stringify(payload)
  for (const key of [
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
  ]) {
    expect(json, `response must not contain key "${key}"`).not.toMatch(new RegExp(`"${key}"\\s*:`))
  }
}

describe('Round12 运维总览：GET /app/monitor/ops/overview（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let matrix: AccountMatrix
  let rootClient: WalnutApiClient
  let developerClient: WalnutApiClient
  /** admin / visitor 轮流登录同一台设备（device initial 限流 4/min：全文件只用 3 个客户端） */
  let adminClient: WalnutApiClient
  const deviceIds: string[] = []

  /**
   * 同一台设备上切换账号：先 signout 收敛旧会话（失败则 SQL 撤销该设备 refresh token），
   * 清空本地 auth 再重新 OPAQUE 登录（与 authorization-matrix 的 loginAs 同口径；否则旧签名
   * 上下文会让下一次 login/start 撞 40112）。
   */
  async function loginAs(client: WalnutApiClient, account: MatrixAccount): Promise<void> {
    if (client.getAuth() !== null) {
      const res = await client.root('POST', client.apiPath('/auth/signout'))
      if (bodyOf(res).code !== 20000) {
        await client.pgDataSource.query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [client.getAuth()!.userId, client.deviceId],
        )
      }
    }
    client.setAuth(null)
    await loginMatrixAccount(app, client, account)
  }

  beforeAll(async () => {
    app = await createApiApp()
    matrix = await seedAccountMatrix(app)

    rootClient = await WalnutApiClient.create(app)
    developerClient = await WalnutApiClient.create(app)
    adminClient = await WalnutApiClient.create(app)
    deviceIds.push(rootClient.deviceId, developerClient.deviceId, adminClient.deviceId)

    await loginMatrixAccount(app, rootClient, matrix.accounts.root)
    await loginMatrixAccount(app, developerClient, matrix.accounts.developer)
  })

  afterAll(async () => {
    if (matrix !== undefined) {
      await cleanupAccountMatrix(app, matrix, { deviceIds })
    }
    await app?.close()
  })

  it('root / developer → 20000：固定 key 快照、no-store、v3 X-Response-Sign、10s 缓存复用', async () => {
    const rootRes = await rootClient.root('GET', rootClient.apiPath(OVERVIEW_PATH))
    expectOk(rootRes, 'root ops overview')
    const rootData = bodyOf<OpsOverviewData>(rootRes).data

    // ── 顶层 / 嵌套固定 key 快照 ────────────────────────────────────────────────
    expect(sortedKeys(rootData)).toEqual([
      'cached',
      'cachedUntil',
      'generatedAt',
      'health',
      'instance',
      'process',
      'signals',
      'truncatedSignals',
    ])
    expect(sortedKeys(rootData.instance)).toEqual(['env', 'node', 'uptimeSec'])
    expect(sortedKeys(rootData.health)).toEqual(['latencyMs', 'pg', 'redis', 'status'])
    expect(sortedKeys(rootData.health.latencyMs)).toEqual(['pg', 'redis'])
    expect(sortedKeys(rootData.process)).toEqual([
      'heapTotalBytes',
      'heapUsedBytes',
      'loadAvg1m',
      'rssBytes',
    ])
    // 固定 10 个信号 key（缺项也必须是空数组，不能缺 key）
    expect(sortedKeys(rootData.signals)).toEqual([
      'cleanupConsecutiveFailures',
      'eventBusUp',
      'loginAttempts',
      'mfaVerify',
      'securityErrors',
      'sessionKeyEvents',
      'sessionsActive',
      'signRequests',
      'signResponses',
      'workerHeartbeat',
    ])

    // ── 健康 / 实例 / 进程读数（真实 PG + Redis 应 up；形状固定）───────────────
    expect(rootData.health.status).toBe('ok')
    expect(rootData.health.pg).toBe('up')
    expect(rootData.health.redis).toBe('up')
    expect(rootData.health.latencyMs.pg).toBeTypeOf('number')
    expect(rootData.health.latencyMs.redis).toBeTypeOf('number')
    expect(rootData.health.latencyMs.pg).toBeGreaterThanOrEqual(0)
    expect(rootData.instance.env).toBeTypeOf('string')
    expect(rootData.instance.node).toBe(process.version)
    expect(rootData.instance.uptimeSec).toBeGreaterThanOrEqual(0)
    expect(rootData.process.rssBytes).toBeGreaterThan(0)
    expect(rootData.process.heapUsedBytes).toBeGreaterThan(0)
    expect(rootData.process.heapTotalBytes).toBeGreaterThanOrEqual(rootData.process.heapUsedBytes)

    // ── 时间戳 / 缓存标记 ──────────────────────────────────────────────────────
    expect(rootData.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(rootData.cachedUntil).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(Date.parse(rootData.cachedUntil) - Date.parse(rootData.generatedAt)).toBe(10_000)
    expect(rootData.cached).toBe(false)
    expect(rootData.truncatedSignals).toEqual([])

    // ── 每个信号行都满足受控形状（labels 对象 + 有限 number；workerHeartbeat 只留 role） ─
    for (const [key, rows] of Object.entries(rootData.signals)) {
      expect(Array.isArray(rows), `${key} rows array`).toBe(true)
      expect(rows.length, `${key} rows cap`).toBeLessThanOrEqual(50)
      for (const row of rows) {
        expect(sortedKeys(row)).toEqual(['labels', 'value'])
        expect(typeof row.labels).toBe('object')
        expect(Number.isFinite(row.value)).toBe(true)
      }
    }
    for (const row of rootData.signals.workerHeartbeat ?? []) {
      expect(sortedKeys(row.labels)).toEqual(['role'])
    }
    expect(JSON.stringify(rootData)).not.toContain('worker_instance')

    // ── 无敏感字段 / 主机名 / 连接串 / 异常 message ─────────────────────────────
    expectNoSensitiveKeys(rootData)
    const json = JSON.stringify(rootData)
    expect(json).not.toContain('hostname')
    expect(json).not.toContain('127.0.0.1')
    expect(json).not.toContain('localhost')
    expect(json).not.toMatch(/password\s*=/i)

    // ── 响应头：no-store；已验签会话任意成功路径都带 v3 X-Response-Sign ─────────────
    expect(rootRes.headers['cache-control']).toBe('no-store')
    expect(rootRes.headers['x-response-sign']).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)

    // ── developer → 20000；紧接着的请求命中同一 10s 快照（generatedAt 相同、cached=true） ─
    const developerRes = await developerClient.root('GET', developerClient.apiPath(OVERVIEW_PATH))
    expectOk(developerRes, 'developer ops overview')
    const developerData = bodyOf<OpsOverviewData>(developerRes).data

    expect(developerData.generatedAt).toBe(rootData.generatedAt)
    expect(developerData.cachedUntil).toBe(rootData.cachedUntil)
    expect(developerData.cached).toBe(true)
    expect(developerData.health).toEqual(rootData.health)
    expect(sortedKeys(developerData.signals)).toEqual(sortedKeys(rootData.signals))
    expect(developerRes.headers['cache-control']).toBe('no-store')
    expect(developerRes.headers['x-response-sign']).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)

    // 第三次请求仍是同一快照
    const againRes = await rootClient.root('GET', rootClient.apiPath(OVERVIEW_PATH))
    expectOk(againRes, 'root ops overview (cached)')
    const againData = bodyOf<OpsOverviewData>(againRes).data
    expect(againData.generatedAt).toBe(rootData.generatedAt)
    expect(againData.cached).toBe(true)
  })

  it('拒绝面：visitor 40105、admin 40106（角色门先于权限）、匿名 40101；均无 data', async () => {
    // visitor：VisitorDeny 先于角色/权限门 → 40105（不是 40106）
    await loginAs(adminClient, matrix.accounts.visitorOnly)
    const visitorRes = await adminClient.root('GET', adminClient.apiPath(OVERVIEW_PATH))
    expect(bodyOf(visitorRes).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
    expect(bodyOf(visitorRes).data).toBeNull()

    // admin：非 root/developer → 角色门 40106（seed 未给 app:monitor:server:* 权限）
    await loginAs(adminClient, matrix.accounts.admin)
    const adminRes = await adminClient.root('GET', adminClient.apiPath(OVERVIEW_PATH))
    expect(bodyOf(adminRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_ROLE_PERMISSION,
    )
    expect(bodyOf(adminRes).data).toBeNull()

    // 匿名（不带 Authorization）→ 40101
    const anonRes = await rootClient.anon('GET', rootClient.apiPath(OVERVIEW_PATH))
    expect(bodyOf(anonRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    expect(bodyOf(anonRes).data).toBeNull()

    for (const res of [visitorRes, adminRes, anonRes]) {
      expect(JSON.stringify(bodyOf(res))).not.toContain('generatedAt')
      expect(JSON.stringify(bodyOf(res))).not.toContain('signRequests')
    }
  })

  it('只读边界：POST / PUT / PATCH / DELETE overview 均不存在（40400），不产生写入口', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await rootClient.root(
        method,
        rootClient.apiPath(OVERVIEW_PATH),
        method === 'DELETE' ? undefined : {},
      )
      expect(bodyOf(res).code, `${method} must not be a write route`).toBe(
        WalnutAdminConstAppResponseCode.NOT_FOUND,
      )
      expect(bodyOf(res).data).toBeNull()
    }
  })
})
