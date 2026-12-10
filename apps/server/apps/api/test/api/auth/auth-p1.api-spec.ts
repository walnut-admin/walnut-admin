import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * P1-5（2026-12-11）：会话管理 API（真实 HTTP 全链）。
 *
 * 覆盖：
 * - `GET /auth/sessions`：当前用户现役会话可见、`current=true`、realm/clientType 落地、
 *   clientType 过滤；
 * - `POST /auth/sessions/revoke-all`：`keepCurrent=true` 保留当前会话（旧 AT 仍可用），
 *   `keepCurrent=false` 全端登出后旧 AT 下一次请求即 40101（不等 AT 过期）。
 *
 * 策略 / 绝对上限 / reuse detection 的分支在 `refresh.reuse.spec.ts` 与
 * `client-policy.service.spec.ts` 用本地 fixture 覆盖（需要精确构造 RT 行时间戳，
 * 放在 HTTP 层反而会引入对时序的赌注）。
 */

interface SessionItem {
  sid: string | null
  deviceId: string
  clientType: string
  realm: string
  current: boolean
  absoluteExpiresAt: string | null
}

describe('P1 会话管理：list / revoke-all（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null

  const seed8 = randomUUID().slice(0, 8)

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `auth-p1-${seed8}`)

    // MFA verify 的「已启用类型数 ≥ methodsRequiredCount」判据需要真实因子行
    // （authz-p0 同款 probe；备用码/secret 不参与本 spec 的轮换路径）
    await api.pgDataSource.query(
      'INSERT INTO sys_user_mfa (user_id, type, device_id, name) VALUES ($1, $2, $3, $4)',
      [fixture.userId, 'totp', api.deviceId, 'auth-p1-probe'],
    )

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [fixture.roleId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app?.close()
  })

  it('GET /auth/sessions 返回当前会话（current=true，clientType=admin-web，realm=admin）', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(res, 'list own sessions')

    const data = bodyOf<{ items: SessionItem[] }>(res).data
    expect(data.items.length).toBeGreaterThan(0)

    const current = data.items.filter((item) => item.current)
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({
      deviceId: api.deviceId,
      clientType: 'admin-web',
      realm: 'admin',
    })
    // 列表返回 PG uuid 形态（带连字符）；会话键/JWT sid 是无连字符的 32 hex，
    // 两者在 AuthSessionService.getCacheKey 内归一。
    expect(current[0]?.sid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
  })

  it('GET /auth/sessions?clientType=miniapp 过滤为空（不泄漏其他端会话）', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions?clientType=miniapp'))
    expectOk(res, 'list sessions filtered by clientType')

    expect(bodyOf<{ items: SessionItem[] }>(res).data.items).toEqual([])
  })

  it('同设备跨端：miniapp + admin-web 并存；按 sid 踢 miniapp 不影响 admin-web（P1-5）', async () => {
    // 端侧登录（P1-8）尚未提供第二个 HTTP 登录入口 —— 这里直接落一条同设备 miniapp
    // RT 行（等价于未来 app 端登录的存储形态），验证唯一索引 / 会话列表 / 按 sid 精确踢。
    const miniSid = randomUUID()
    await api.pgDataSource.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, absolute_expires_at)
       VALUES ($1, $2, $3, 'enc-simulated', now() + interval '1 hour', $4, 'miniapp', 'admin', now() + interval '7 days')`,
      [`p1-mini-${randomUUID()}`, fixture!.userId, api.deviceId, miniSid],
    )

    const list = await api.root('GET', api.apiPath('/auth/sessions'))
    const items = bodyOf<{ items: SessionItem[] }>(list).data.items
    expect(items).toHaveLength(2)
    expect(new Set(items.map((item) => item.clientType))).toEqual(new Set(['admin-web', 'miniapp']))

    const mini = items.find((item) => item.clientType === 'miniapp')!
    expect(mini.sid).toBe(miniSid)
    const removed = await api.root(
      'DELETE',
      api.apiPath(`/auth/sessions/${encodeURIComponent(mini.sid!)}`),
    )
    expectOk(removed, 'revoke miniapp session by sid')

    // admin-web 的会话不受影响
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'admin-web still alive')

    const after = await api.root('GET', api.apiPath('/auth/sessions'))
    const remaining = bodyOf<{ items: SessionItem[] }>(after).data.items
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.clientType).toBe('admin-web')
    expect(remaining[0]?.current).toBe(true)
  })

  it('revoke-all keepCurrent=true：保留当前会话，旧 AT 继续可用', async () => {
    const revoke = await api.root('POST', api.apiPath('/auth/sessions/revoke-all'), {
      keepCurrent: true,
    })
    expectOk(revoke, 'revoke-all keepCurrent')
    expect(bodyOf<{ revoked: number }>(revoke).data.revoked).toBe(0)

    const permissions = await api.root('GET', api.apiPath('/auth/permissions'))
    expectOk(permissions, 'permissions after keepCurrent revoke-all')
  })

  it('revoke-all keepCurrent=false：全端登出，旧 AT 下一次请求即 40101', async () => {
    const revoke = await api.root('POST', api.apiPath('/auth/sessions/revoke-all'), {
      keepCurrent: false,
    })
    expectOk(revoke, 'revoke-all all')
    expect(bodyOf<{ revoked: number }>(revoke).data.revoked).toBeGreaterThan(0)

    const permissions = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(permissions).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })
})
