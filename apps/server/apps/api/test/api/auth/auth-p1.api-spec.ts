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
