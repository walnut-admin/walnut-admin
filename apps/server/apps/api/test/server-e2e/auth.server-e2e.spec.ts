import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2EIdentity } from './helpers/const'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { countKeys } from '../integration/helpers/redis-isolation'
import { fetchHealth, ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { countDevDbRunKeys, createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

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

  it('k1 硬 observe：非法 x-client-type 不改变非登录端点的成功路径', async () => {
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

    // 当前 K1 的行为是「只记录、不拒绝」。K2 上线后这里会变化 —— 改断言时同步 K2 口径。
    expect(response.status).toBe(200)
    expect(body.code).toBe(20000)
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
})
