import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AuthClientPolicyService, SessionMaintenanceService } from '@walnut-server/auth'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * 真实 PG/Redis：身份一致性（AT `ct` × 会话 clientType 相等）× 会话维护基线。
 *
 * 全局模型下身份一致性只比较 `clientType`；会话维护只识别「合法端集合之外」的存量行
 * （防御纵深，正常写入被 DB CHECK 约束在四端内），不会误杀任何合法的跨端会话。
 */

interface SessionRow {
  id: string
  jti: string
  session_id: string | null
  client_type: string
  revoked: boolean
  revoke_reason: string | null
}

describe('身份一致性 × 会话维护基线（真实 HTTP + PG/Redis）', () => {
  let app: NestExpressApplication
  let fixture: WalnutRootUserFixture
  let legacyClient: WalnutApiClient
  let controlClient: WalnutApiClient
  let reloginClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []

  async function rowsOf(client: WalnutApiClient): Promise<SessionRow[]> {
    return client.pgDataSource.query<SessionRow[]>(
      `SELECT id, jti, session_id, client_type, revoked, revoke_reason
         FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2
        ORDER BY created_at DESC`,
      [fixture.userId, client.deviceId],
    )
  }

  async function loginClient(client: WalnutApiClient): Promise<void> {
    client.setAuth(null)
    const tokens = await performHttpOpaqueLoginWithClient(client, app, fixture)
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
  }

  beforeAll(async () => {
    app = await createApiApp()
    legacyClient = await WalnutApiClient.create(app)
    controlClient = await WalnutApiClient.create(app)
    reloginClient = await WalnutApiClient.create(app)
    deviceIds.push(legacyClient.deviceId, controlClient.deviceId, reloginClient.deviceId)

    fixture = await registerRootUserFixture(app, controlClient.pgDataSource, `auth-r1-${seed8}`)

    // 默认 on_new_login=replace：同一 fixture 会在 legacyClient / controlClient 两台设备登录
    // （对照行 + 清理后重登），需要同端多设备并存 → 显式 allow；afterAll 恢复基线。
    await controlClient.pgDataSource.query(
      `UPDATE auth_client_policy SET on_new_login = 'allow', max_sessions = 5, updated_at = now()
        WHERE client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate('admin-web')

    await loginClient(legacyClient)
    await loginClient(controlClient)
  })

  afterAll(async () => {
    if (app !== undefined) {
      const admin = controlClient.pgDataSource
      const userIds = [fixture.userId]
      await admin.query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [userIds])
      await admin.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await cleanupRootUserFixture(admin, fixture)
      await admin.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await controlClient.cleanupWalnutCacheKeys(seed8, ...userIds, ...deviceIds)
      await admin.query(
        `UPDATE auth_client_policy SET on_new_login = NULL, max_sessions = NULL, updated_at = now()
          WHERE client_type = 'admin-web'`,
      )
    }

    await app?.close()
  })

  it('RT 行 clientType 与会话不一致 → refresh 40121，且不轮换', async () => {
    const [row] = await rowsOf(legacyClient)
    if (row === undefined) {
      throw new Error('[auth-r1-enforce] expected an active RT row after login')
    }
    // 会话记录是 admin-web（浏览器 cookie 通道）；把 RT 行改成 miniapp →
    // 锁内会话一致性（session.clientType × rowClientType）不一致 → 40121。
    await legacyClient.pgDataSource.query(
      `UPDATE auth_refresh_token SET client_type = 'miniapp' WHERE id = $1`,
      [row.id],
    )

    try {
      const res = await legacyClient.root('POST', legacyClient.apiPath('/auth/refresh'))
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)

      const rows = await rowsOf(legacyClient)
      expect(rows.find((item) => item.id === row.id)?.revoked).toBe(false)
      expect(rows.find((item) => item.revoked === false)?.id).toBe(row.id)
    } finally {
      await legacyClient.pgDataSource.query(
        `UPDATE auth_refresh_token SET client_type = 'admin-web' WHERE id = $1`,
        [row.id],
      )
    }
  })

  it('preview（dry-run）：四端内合法行（含跨载体存储形态）不进入清理候选，输出不含 jti', async () => {
    const service = app.get(SessionMaintenanceService)
    // 合法跨载体行：admin 账号的 miniapp RT 行（有效 clientType）不是维护目标
    const [control] = await rowsOf(controlClient)
    if (control === undefined) throw new Error('[auth-r1-enforce] expected a control RT row')
    await controlClient.pgDataSource.query(
      `UPDATE auth_refresh_token SET client_type = 'miniapp' WHERE id = $1`,
      [control.id],
    )
    try {
      const preview = await service.preview({ userId: fixture.userId })
      expect(preview.total).toBe(0)
      expect(preview.rows).toEqual([])
      expect(preview.userIds).toEqual([])

      const serialized = JSON.stringify(preview)
      expect(serialized).not.toContain(control.jti)
      expect(serialized).not.toContain('jti')

      // dry-run / apply 都不改数据
      const apply = await service.apply({ userId: fixture.userId })
      expect(apply.revoked).toBe(0)
      const after = await rowsOf(controlClient)
      expect(after.find((item) => item.id === control.id)?.revoked).toBe(false)
    } finally {
      await controlClient.pgDataSource.query(
        `UPDATE auth_refresh_token SET client_type = 'admin-web' WHERE id = $1`,
        [control.id],
      )
    }
  })

  it('清理后用户仍能重新登录', async () => {
    await loginClient(reloginClient)

    expect(reloginClient.getAuth()).not.toBeNull()
  })

  it('活跃会话基线：getStats 只按 clientType 分组（无旧账号维度字段）', async () => {
    const service = app.get(SessionMaintenanceService)

    const stats = await service.getStats()

    expect(Object.keys(stats).sort()).toEqual(['byClientType', 'total'])
    expect(stats.total).toBeGreaterThanOrEqual(1)
    expect(stats.byClientType).toHaveProperty('admin-web')
  })
})
