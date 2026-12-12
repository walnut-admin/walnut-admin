import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2EIdentity } from './helpers/const'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { countKeys } from '../integration/helpers/redis-isolation'
import { fetchHealth, ServerE2eApiClient } from './helpers/client'
import { SERVER_E2E_METRICS_TOKEN, serverE2eIdentity } from './helpers/const'
import { countDevDbRunKeys, createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * 读本轮子进程的 `walnut_auth_admission_would_deny_total{code=...}`。
 * 指标面只在本轮 e2e 启用（Bearer token 由 setup 注入子进程 env），不落日志。
 */
async function wouldDenyCount(baseUrl: string, code: string): Promise<number> {
  const response = await fetch(`${baseUrl}/internal/metrics`, {
    headers: { authorization: `Bearer ${SERVER_E2E_METRICS_TOKEN}` },
  })
  expect(response.status).toBe(200)

  const text = await response.text()
  const pattern = new RegExp(
    `^walnut_auth_admission_would_deny_total\\{code="${code}"\\} ([0-9.]+)$`,
    'm',
  )
  const match = pattern.exec(text)

  return match === null ? 0 : Number.parseFloat(match[1] ?? '0')
}

/**
 * 真实 server e2e 的最小 smoke：验证外部进程 + 真实 TCP/HTTP 这条链路本身。
 * 覆盖启动 / 健康探针 / 隔离身份 / admin-web OPAQUE 登录取 AT+RT / K0-K1 当前负路径行为。
 * 这是底座验证，不是认证矩阵；矩阵仍跑 `test:integration`，本套按同一 harness 扩面。
 */

const DEVICE_INITIAL_BODY = {
  deviceInfo: {},
  hardwareInfo: {},
  sr: { height: 1080, width: 1920 },
  vp: { height: 900, width: 1600 },
  private: false,
} as const

describe('server-e2e smoke（真实子进程 + 真实 HTTP）', () => {
  let identity: ServerE2EIdentity
  let api: ServerE2eApiClient
  let pg: Client
  let redis: RedisClientType

  beforeAll(async () => {
    identity = serverE2eIdentity()
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()
    api = await ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
    })
  })

  afterAll(async () => {
    await pg?.end()
    await redis?.quit()

    if (identity === undefined) {
      return
    }

    // 只读探针：本轮键不能出现在 dev 缓存（DB 0）
    expect(await countDevDbRunKeys(identity.runId)).toBe(0)
  })

  it('server 子进程启动后 /health/live 与 /health/ready 均正常', async () => {
    const live = await fetchHealth(identity.baseUrl, '/health/live')
    expect(live.status).toBe(200)
    expect(live.body).toMatchObject({ status: 'ok' })

    const ready = await fetchHealth(identity.baseUrl, '/health/ready')
    expect(ready.status).toBe(200)
    expect(ready.body).toMatchObject({
      status: 'ok',
      checks: { pg: 'up', redis: 'up' },
    })
  })

  it('隔离身份真实生效：独立 PG 库 + 租约 Redis 逻辑库 + 唯一键前缀', async () => {
    expect(identity.databaseName).toMatch(/^walnut_admin_e2e_/)
    expect(identity.databaseName).not.toBe(identity.devDatabaseName)
    expect(identity.redisDbIndex).toBeGreaterThanOrEqual(1)
    expect(identity.redisDbIndex).toBeLessThanOrEqual(15)
    expect(identity.cachePrefix).toContain(identity.runId)

    // 真实连到本轮库，并确认迁移 + seed 的结构/数据都在
    const database = await pg.query<{ database: string }>('SELECT current_database() AS database')
    expect(database.rows[0]?.database).toBe(identity.databaseName)

    const tables = await pg.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('sys_user', 'sys_user_identity', 'auth_refresh_token', 'sys_role')`,
    )
    expect(tables.rows[0]?.count).toBe(4)

    const adminIdentity = await pg.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM sys_user_identity i
         JOIN sys_user u ON u.id = i.user_id
        WHERE u.user_name = $1 AND i.type = 'password' AND i.purpose = 'login'`,
      [identity.adminUserName],
    )
    expect(adminIdentity.rows[0]?.count).toBe(1)

    // 服务端确实把缓存写进了租到的逻辑库（键带本轮前缀）
    const runKeys = await countKeys(redis, `*${identity.runId}*`)
    expect(runKeys).toBeGreaterThan(0)
  })

  it('非法 x-client-type 在非登录端点同样由 RealmGuard 统一 40099（不静默降级）', async () => {
    const response = await api.request({
      method: 'POST',
      path: '/system/device/initial',
      body: DEVICE_INITIAL_BODY,
      headers: { 'x-client-type': 'not-a-client' },
      sign: false,
      // 不覆盖已握手设备的 DEVICE_ID cookie
      captureCookies: false,
    })
    const body = response.body as { code: number; msg?: string }

    // 非法声明是 malformed request：无论 admission mode / 是否已登录，RealmGuard
    // 都在准入前拒绝，不再按 admin-web 回落。统一异常壳仍是 HTTP 200 + body.code。
    expect(response.status).toBe(200)
    expect(body.code).toBe(40099)
  })

  it('k0：登录入口的非法 x-client-type 仍受控 40099（不静默降级）', async () => {
    const attempt = await api.attemptOpaqueLogin({
      userName: identity.adminUserName,
      password: identity.adminPassword,
      clientTypeHeader: 'not-a-client',
    })
    expect(attempt.code).toBe(40099)
    expect(attempt.tokens).toBeNull()
  })

  it('跨 realm 声明（miniapp）在 admin 口令登录入口被 40122 拒绝', async () => {
    const attempt = await api.attemptOpaqueLogin({
      userName: identity.adminUserName,
      password: identity.adminPassword,
      clientTypeHeader: 'miniapp',
    })
    expect(attempt.code).toBe(40122)
    expect(attempt.tokens).toBeNull()
  })

  it('admin-web OPAQUE 登录拿到 AT/RT，并能用 RT 轮换 AT', async () => {
    const tokens = await api.loginWithOpaque({
      userName: identity.adminUserName,
      password: identity.adminPassword,
    })

    expect(tokens.accessToken.length).toBeGreaterThan(0)
    expect(tokens.sessionKey.length).toBeGreaterThan(0)
    expect(api.hasCookie('RT_JTI')).toBe(true)

    const payload = ServerE2eApiClient.decodeAccessToken(tokens.accessToken)
    expect(payload.ct).toBe('admin-web')
    expect(payload.realm).toBe('admin')
    expect(typeof payload.sid).toBe('string')

    const refreshed = await api.refresh()
    expect(refreshed.length).toBeGreaterThan(0)
    expect(refreshed).not.toBe(tokens.accessToken)
    expect(api.hasCookie('RT_JTI')).toBe(true)
  })

  it.skipIf(['all', 'default-deny'].includes(serverE2eIdentity().authAdmissionMode))(
    'k3.5 抽样 observe：新声明的 app realm 端点对 admin AT would_deny 40122，响应不被准入层改写',
    async () => {
      // 抽样端点（K3.5 新声明，无 realm 手写比较）：
      // - GET /auth/wechat/status：类级 @RequireRealm('app')，admin AT 应只记录 would_deny；
      // - GET /auth/mfa/status：类级 admin realm + MFAFree，admin AT 应放行且不产生 would_deny。
      if (api.authTokens === null) {
        await api.loginWithOpaque({
          userName: identity.adminUserName,
          password: identity.adminPassword,
        })
      }

      const beforeDeny = await wouldDenyCount(identity.baseUrl, '40122')
      const wechatStatus = await api.root('GET', '/auth/wechat/status')
      const afterDeny = await wouldDenyCount(identity.baseUrl, '40122')

      expect(afterDeny, 'admin AT 访问 app realm 端点必须记录 40122 would_deny').toBeGreaterThan(
        beforeDeny,
      )
      expect(wechatStatus.status).toBe(200)
      // observe 不改变请求结果：RealmGuard 只记录，真正的业务结果仍由 handler 决定
      expect((wechatStatus.body as { code?: number }).code).not.toBe(40122)

      const beforeAllowedDeny = await wouldDenyCount(identity.baseUrl, '40122')
      const mfaStatus = await api.root('GET', '/auth/mfa/status')
      const afterAllowedDeny = await wouldDenyCount(identity.baseUrl, '40122')

      expect(mfaStatus.status).toBe(200)
      expect((mfaStatus.body as { code?: number }).code).toBe(20000)
      expect(afterAllowedDeny, 'admin AT 访问 admin realm 端点不得产生 would_deny').toBe(
        beforeAllowedDeny,
      )
    },
  )
})
