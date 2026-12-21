import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../api/helpers/auth-login'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../../api/helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../api/helpers/auth-login'
import { createApiApp } from '../../api/helpers/create-api-app'

/**
 * R3-B0 集成：`/internal/metrics` 真实 HTTP 栈 + Auth 指标计数（PG + Redis）。
 *
 * 判据：
 * - 端点挂在 raw Express 上（逃逸 Nest 信封 / guard 链），无 token 401、错 token 401、
 *   正确 token 200 且是 Prometheus 文本；POST 405；
 * - 登录成功经真实 PG/Redis 链后 `walnut_auth_login_attempts_total` 对应 labels +1；
 * - 真实 40120（bump authz version 后用旧 AT 请求）→ `security_errors_total{code=40120,scope=http}` +1；
 * - 响应体不含 METRICS_TOKEN。
 */

const METRICS_TOKEN = 'integration-metrics-token-0123456789abcdef'

describe('r3-b0：/internal/metrics 与 Auth 指标（真实 HTTP + PG + Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  const seed = randomUUID().slice(0, 8)
  let originalEnabled: string | undefined
  let originalToken: string | undefined

  beforeAll(async () => {
    originalEnabled = process.env.METRICS_ENABLED
    originalToken = process.env.METRICS_TOKEN
    process.env.METRICS_ENABLED = 'true'
    process.env.METRICS_TOKEN = METRICS_TOKEN

    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `metrics-${seed}`)

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    // 40120 用例要先把 sk1 登记好（否则第一次 root() 会在 bump 之后补登记 challenge，
    // 用旧 AT 先记一次 40120）。登记要求 fresh-login + 本会话 MFA verified（同其它 spec 的引导）。
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (fixture !== null && api !== undefined) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed, api.deviceId, fixture.userId)
    }

    await app.close()

    if (originalEnabled === undefined) delete process.env.METRICS_ENABLED
    else process.env.METRICS_ENABLED = originalEnabled

    if (originalToken === undefined) delete process.env.METRICS_TOKEN
    else process.env.METRICS_TOKEN = originalToken
  })

  async function scrape(authorization?: string) {
    const request = supertest(app.getHttpServer()).get('/internal/metrics')
    if (authorization !== undefined) request.set('Authorization', authorization)
    return request
  }

  it('无 token / 错 token → 401 + WWW-Authenticate + no-store', async () => {
    const anonymous = await scrape()
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers['www-authenticate']).toBe('Bearer')
    expect(anonymous.headers['cache-control']).toBe('no-store')

    const wrong = await scrape('Bearer wrong-token')
    expect(wrong.status).toBe(401)
  })

  it('正确 token → 200，Prometheus 文本，登录成功计数可见，且不回显 token', async () => {
    const response = await scrape(`Bearer ${METRICS_TOKEN}`)

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toContain('text/plain')
    expect(response.headers['content-type']).toContain('version=0.0.4')
    expect(response.headers['cache-control']).toBe('no-store')

    const text = response.text
    expect(text).toContain('# TYPE walnut_auth_login_attempts_total counter')
    expect(text).toMatch(
      /walnut_auth_login_attempts_total\{method="opaque",realm="admin",client_type="admin-web",result="success"\} 1/,
    )
    expect(text).toContain('# TYPE walnut_process_cpu_user_seconds_total counter')
    expect(text).not.toContain(METRICS_TOKEN)
  })

  it('非 GET → 405 + Allow: GET', async () => {
    const response = await supertest(app.getHttpServer())
      .post('/internal/metrics')
      .set('Authorization', `Bearer ${METRICS_TOKEN}`)

    expect(response.status).toBe(405)
    expect(response.headers.allow).toBe('GET')
  })

  it('真实 40120（旧 AT + bump 后的 authzVersion）→ security_errors_total{code=40120,scope=http} +1', async () => {
    // 首次 root() 会先懒登记 sk1（challenge/register 用当前 AT）。若放到 bump 之后，
    // 登记用的 challenge 请求会拿旧 AT 先触发一次 40120，主请求再 +1 ⇒ 计数变 2。
    // 先完成登记，再做 bump，让被测的 /auth/permissions 成为唯一一次 40120。
    expect(
      await api.ensureTestSessionKey(api.getAuth()!.accessToken),
      'sk1 warm-up before bump',
    ).not.toBeNull()
    const before = await scrape(`Bearer ${METRICS_TOKEN}`)
    const beforeCount = /walnut_auth_security_errors_total\{code="40120",scope="http"\} (\d+)/.exec(
      before.text,
    )
    const baseline = beforeCount === null ? 0 : Number(beforeCount[1])

    const authz = app.get(AppTechCacheAuthzService)
    await authz.bumpVersion(fixture!.userId)

    const denied = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(denied).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )

    const response = await scrape(`Bearer ${METRICS_TOKEN}`)
    expect(response.text).toMatch(
      new RegExp(
        `walnut_auth_security_errors_total\\{code="40120",scope="http"\\} ${baseline + 1}(\\s|$)`,
      ),
    )
  })

  it('sessions_active Gauge 由 PG 现役会话 scrape-time 聚合（多副本同值）', async () => {
    const rows: Array<{ realm: string; clientType: string; count: number }> =
      await api.pgDataSource.query(
        `SELECT client_type AS "clientType", realm, count(*)::int AS count
           FROM auth_refresh_token
          WHERE revoked = false AND expired_at > now()
          GROUP BY client_type, realm`,
      )
    const adminWeb = rows.find((row) => row.realm === 'admin' && row.clientType === 'admin-web')
    expect(adminWeb?.count ?? 0).toBeGreaterThanOrEqual(1)

    const response = await scrape(`Bearer ${METRICS_TOKEN}`)
    expect(response.text).toContain('# TYPE walnut_auth_sessions_active gauge')
    expect(response.text).toMatch(
      new RegExp(
        `walnut_auth_sessions_active\\{realm="admin",client_type="admin-web"\\} ${adminWeb!.count}(\\s|$)`,
      ),
    )
  })

  it('所有指标标签都不含敏感维度（userId / jti / deviceId / 原始路由）', async () => {
    const response = await scrape(`Bearer ${METRICS_TOKEN}`)
    const text = response.text

    expect(text).not.toMatch(/labelname="(userId|jti|deviceId|sessionId|path|url)"/)
    expect(text).not.toContain(fixture!.userId)
    expect(text).not.toContain(api.deviceId)
    expect(text).not.toContain('/auth/permissions')
  })
})
