import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import {
  AuthAuditService,
  AuthClientPolicyService,
  AuthSessionService,
  SessionMaintenanceService,
} from '@walnut-server/auth'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * 真实 PG/Redis：身份一致性（K7a：realm / ct 相等 + 载体矩阵）× 存量跨域会话 × 清理 CLI。
 * 覆盖 admin×miniapp 行 40121（载体不承载）、真跨域行 dry-run / apply、幂等与重新登录。
 * 不再有旧开关回滚；准入回滚只保留 `AUTH_ADMISSION_MODE=observe`。
 */

interface LegacyRow {
  id: string
  jti: string
  session_id: string | null
  client_type: string
  realm: string
  revoked: boolean
  revoke_reason: string | null
}

describe('身份一致性 × 存量会话清理（真实 HTTP + PG/Redis）', () => {
  let app: NestExpressApplication
  let fixture: WalnutRootUserFixture
  /** 另一用户：用于证明 userId 过滤 / apply 不误伤其他用户的存量行 */
  let otherFixture: WalnutRootUserFixture
  let otherLegacyRowId = ''

  /** legacy 行：登录后由 SQL 改成跨域旧行 */
  let legacyClient: WalnutApiClient
  /** 对照组：正常会话，用于「只撤目标」与会话列表断言 */
  let controlClient: WalnutApiClient
  /** 清理后重新登录 */
  let reloginClient: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []

  async function rowsOf(client: WalnutApiClient): Promise<LegacyRow[]> {
    return client.pgDataSource.query<LegacyRow[]>(
      `SELECT id, jti, session_id, client_type, realm, revoked, revoke_reason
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

  async function insertSyntheticDevice(deviceId: string): Promise<void> {
    await controlClient.pgDataSource.query(
      'INSERT INTO sys_device (device_name, device_id, device_info, ip_history) VALUES ($1, $2, $3::jsonb, ARRAY[]::text[])',
      [`device-${deviceId.slice(-8)}`, deviceId, '{}'],
    )
    deviceIds.push(deviceId)
  }

  /**
   * K7a：admin 账号的 miniapp 行（行 realm=admin）是**合法**的 —— realm 权威是账号，
   * 不再由 client_type 推导。这里用来证明刷新 / 维护不会误杀它。
   */
  async function makeCrossCarrierRow(client: WalnutApiClient): Promise<LegacyRow> {
    const [row] = await rowsOf(client)
    if (row === undefined) {
      throw new Error('[auth-r1-enforce] expected an active RT row after login')
    }
    await client.pgDataSource.query(
      `UPDATE auth_refresh_token
          SET client_type = 'miniapp', realm = 'admin'
        WHERE id = $1`,
      [row.id],
    )
    return { ...row, client_type: 'miniapp', realm: 'admin' }
  }

  /**
   * 真正的跨域 legacy 行：行 realm=app 但账号是 admin（rt.realm <> u.realm）。
   * 维护任务只按这一条判存量，不再比较 client_type 推导值。
   */
  async function makeCrossRealmRow(client: WalnutApiClient): Promise<LegacyRow> {
    const [row] = await rowsOf(client)
    if (row === undefined) {
      throw new Error('[auth-r1-enforce] expected an active RT row')
    }
    await client.pgDataSource.query(
      `UPDATE auth_refresh_token
          SET realm = 'app'
        WHERE id = $1`,
      [row.id],
    )
    return { ...row, realm: 'app' }
  }

  beforeAll(async () => {
    app = await createApiApp()
    legacyClient = await WalnutApiClient.create(app)
    controlClient = await WalnutApiClient.create(app)
    reloginClient = await WalnutApiClient.create(app)
    deviceIds.push(legacyClient.deviceId, controlClient.deviceId, reloginClient.deviceId)

    fixture = await registerRootUserFixture(app, controlClient.pgDataSource, `auth-r1-${seed8}`)
    otherFixture = await registerRootUserFixture(
      app,
      controlClient.pgDataSource,
      `auth-r1-other-${seed8}`,
    )

    // 默认 on_new_login=replace：同一 fixture 会在 legacyClient / controlClient 两台设备登录
    // （对照行 + 清理后重登），需要同端多设备并存 → 显式 allow；afterAll 恢复基线。
    await controlClient.pgDataSource.query(
      `UPDATE auth_client_policy SET on_new_login = 'allow', max_sessions = 5, updated_at = now()
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate('admin', 'admin-web')

    await loginClient(legacyClient)
    await loginClient(controlClient)

    // 另一用户的跨域 legacy 行（userId 过滤 / apply 必须不碰它）
    otherLegacyRowId = randomUUID()
    const otherDeviceId = `d1_${randomUUID().replaceAll('-', '')}`
    await insertSyntheticDevice(otherDeviceId)
    await controlClient.pgDataSource.query(
      `INSERT INTO auth_refresh_token
         (id, jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, absolute_expires_at)
       VALUES ($1, $2, $3, $4, 'other-legacy-encrypted', now() + interval '1 hour', $5, 'admin-web', 'app', now() + interval '7 days')`,
      [
        otherLegacyRowId,
        `other-legacy-${randomUUID()}`,
        otherFixture.userId,
        otherDeviceId,
        randomUUID(),
      ],
    )
  })

  afterAll(async () => {
    if (app !== undefined) {
      const admin = controlClient.pgDataSource
      const userIds = [fixture.userId, otherFixture.userId]
      await admin.query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [userIds])
      await admin.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await cleanupRootUserFixture(admin, fixture)
      await cleanupRootUserFixture(admin, otherFixture)
      await admin.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await controlClient.cleanupWalnutCacheKeys(seed8, ...userIds, ...deviceIds)
      await admin.query(
        `UPDATE auth_client_policy SET on_new_login = NULL, max_sessions = NULL, updated_at = now()
          WHERE realm = 'admin' AND client_type = 'admin-web'`,
      )
    }

    await app?.close()
  })

  it('k7c：app realm × admin-web 行（载体只承载 admin）refresh → 40121，且不轮换', async () => {
    const [row] = await rowsOf(legacyClient)
    if (row === undefined) {
      throw new Error('[auth-r1-enforce] expected an active RT row after login')
    }
    await legacyClient.pgDataSource.query(
      `UPDATE auth_refresh_token SET realm = 'app', client_type = 'admin-web' WHERE id = $1`,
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
        `UPDATE auth_refresh_token SET realm = 'admin' WHERE id = $1`,
        [row.id],
      )
    }
  })

  it('preview（dry-run）：识别真正的跨域 legacy 行、不误杀 admin×miniapp、输出不含 jti', async () => {
    const service = app.get(SessionMaintenanceService)
    // 真正的 legacy：轮换后把现役行改成 rt.realm=app（账号仍是 admin）——唯一清理判据。
    const legacy = await makeCrossRealmRow(legacyClient)
    if (legacy.session_id == null) {
      throw new Error('[auth-r1-enforce] legacy row should carry session_id')
    }
    // 对照：admin 账号 × miniapp 行（realm 一致）不得进入清理候选。
    const validCrossCarrier = await makeCrossCarrierRow(controlClient)

    const report = await service.preview({ userId: fixture.userId })

    expect(report.total).toBeGreaterThanOrEqual(1)
    expect(report.rows.some((row) => row.id === legacy.id)).toBe(true)
    expect(report.rows.some((row) => row.id === validCrossCarrier.id)).toBe(false)
    expect(report.rows.some((row) => row.id === otherLegacyRowId)).toBe(false)
    expect(report.userIds).toContain(fixture.userId)
    expect(report.userIds).not.toContain(otherFixture.userId)

    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain(legacy.jti)
    expect(serialized).not.toContain('jti')

    // dry-run 不改数据
    const after = await rowsOf(legacyClient)
    expect(after.find((row) => row.id === legacy.id)?.revoked).toBe(false)
  })

  it('apply：只撤目标行 + 删会话键 + 审计事件；对照组不受影响', async () => {
    const service = app.get(SessionMaintenanceService)
    const sessionService = app.get(AuthSessionService)
    const audit = app.get(AuthAuditService)

    const [legacy] = await rowsOf(legacyClient)
    const [control] = await rowsOf(controlClient)
    if (legacy?.session_id == null || control === undefined) {
      throw new Error('[auth-r1-enforce] expected legacy session_id and a control row')
    }

    // 会话键在清理前必须存在（否则「被删」断言是空转）
    expect(
      await sessionService.getAuthSessionRecord(
        fixture.userId,
        legacyClient.deviceId,
        legacy.session_id,
      ),
    ).not.toBeNull()

    const auditBefore = audit.getMetricsSnapshot().byType.security_policy ?? 0

    const result = await service.apply({ userId: fixture.userId })

    expect(result.revoked).toBeGreaterThanOrEqual(1)
    expect(result.sessionKeysRevoked).toBeGreaterThanOrEqual(1)
    expect(result.sessionKeyDeleteFailures).toBe(0)

    const after = await rowsOf(legacyClient)
    const cleaned = after.find((row) => row.id === legacy.id)
    expect(cleaned?.revoked).toBe(true)
    expect(cleaned?.revoke_reason).toBe(WalnutAdminConstRevokeRTType.forceQuitOnline)

    // 对照组（正常行）不被动
    const afterControl = (await rowsOf(controlClient)).find((row) => row.id === control.id)
    expect(afterControl?.revoked).toBe(false)

    // 另一用户的 legacy 行不被动（userId 过滤隔离）
    const [otherRow] = await legacyClient.pgDataSource.query<Array<{ revoked: boolean }>>(
      'SELECT revoked FROM auth_refresh_token WHERE id = $1',
      [otherLegacyRowId],
    )
    expect(otherRow?.revoked).toBe(false)

    // Redis 会话键已删除
    expect(
      await sessionService.getAuthSessionRecord(
        fixture.userId,
        legacyClient.deviceId,
        legacy.session_id,
      ),
    ).toBeNull()

    // 审计：每个受影响用户一条 security_policy
    expect(audit.getMetricsSnapshot().byType.security_policy ?? 0).toBeGreaterThan(auditBefore)

    // 会话列表不再出现被清理的行（用对照组的有效 AT 查询）
    const list = await controlClient.root('GET', controlClient.apiPath('/auth/sessions'))
    expectOk(list, 'sessions after cleanup')
    const items = bodyOf<{ items: Array<{ sid: string | null }> }>(list).data.items
    expect(items.some((item) => item.sid === legacy.session_id)).toBe(false)
  })

  it('重复 apply 幂等：第二次 revoked=0，不再新增审计', async () => {
    const service = app.get(SessionMaintenanceService)
    const audit = app.get(AuthAuditService)
    const before = audit.getMetricsSnapshot().byType.security_policy ?? 0

    const result = await service.apply({ userId: fixture.userId })

    expect(result.revoked).toBe(0)
    expect(result.sessionKeysRevoked).toBe(0)
    // 收敛：上一轮成功清理后已清待清理标记 → 本轮不再重复删除会话键 / 不重复审计
    expect(result.sessionKeysRetried).toBe(0)
    expect(result.sessionKeyDeleteFailures).toBe(0)
    expect(audit.getMetricsSnapshot().byType.security_policy ?? 0).toBe(before)
  })

  it('清理后用户仍能重新登录', async () => {
    await loginClient(reloginClient)

    expect(reloginClient.getAuth()).not.toBeNull()
  })

  it('活跃会话基线：getStats 返回现役行总数与分组', async () => {
    const service = app.get(SessionMaintenanceService)

    const stats = await service.getStats()

    expect(stats.total).toBeGreaterThanOrEqual(1)
    expect(stats.byClientType).toHaveProperty('admin-web')
    expect(stats.byRealm).toHaveProperty('admin')
  })

  it('设备过滤：preview / apply --device 只命中该设备的存量行，其他设备保留', async () => {
    const service = app.get(SessionMaintenanceService)
    const admin = controlClient.pgDataSource
    const deviceA = `d1_${randomUUID().replaceAll('-', '')}`
    const deviceB = `d1_${randomUUID().replaceAll('-', '')}`
    const rowA = randomUUID()
    const rowB = randomUUID()
    await insertSyntheticDevice(deviceA)
    await insertSyntheticDevice(deviceB)

    await admin.query(
      `INSERT INTO auth_refresh_token
         (id, jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, absolute_expires_at)
       VALUES
         ($1, $2, $3, $4, 'filter-encrypted', now() + interval '1 hour', $5, 'admin-web', 'app', now() + interval '7 days'),
         ($6, $7, $3, $8, 'filter-encrypted', now() + interval '1 hour', $9, 'admin-web', 'app', now() + interval '7 days')`,
      [
        rowA,
        `filter-a-${randomUUID()}`,
        fixture.userId,
        deviceA,
        randomUUID(),
        rowB,
        `filter-b-${randomUUID()}`,
        deviceB,
        randomUUID(),
      ],
    )

    try {
      const preview = await service.preview({ userId: fixture.userId, deviceId: deviceA })
      expect(preview.rows.map((row) => row.id)).toEqual([rowA])
      expect(preview.deviceIds).toEqual([deviceA])

      const result = await service.apply({ userId: fixture.userId, deviceId: deviceA })
      expect(result.revoked).toBe(1)
      expect(result.rows[0]?.id).toBe(rowA)

      const rows = await admin.query<Array<{ id: string; revoked: boolean }>>(
        'SELECT id, revoked FROM auth_refresh_token WHERE id = ANY($1::uuid[])',
        [[rowA, rowB]],
      )
      expect(rows.find((row) => row.id === rowA)?.revoked).toBe(true)
      expect(rows.find((row) => row.id === rowB)?.revoked).toBe(false)
    } finally {
      await admin.query('DELETE FROM auth_refresh_token WHERE id = ANY($1::uuid[])', [[rowA, rowB]])
    }
  })

  it('活跃会话基线：过期 / 已撤销行不计入 getStats', async () => {
    const service = app.get(SessionMaintenanceService)
    const admin = controlClient.pgDataSource
    const before = await service.getStats()
    const expiredId = randomUUID()
    const revokedId = randomUUID()
    const statsDeviceId = `d1_${randomUUID().replaceAll('-', '')}`
    await insertSyntheticDevice(statsDeviceId)

    await admin.query(
      `INSERT INTO auth_refresh_token
         (id, jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, revoked, revoke_reason, absolute_expires_at)
       VALUES
         ($1, $2, $3, $4, 'stats-encrypted', now() - interval '1 day', $5, 'admin-web', 'admin', false, NULL, now() - interval '1 day'),
         ($6, $7, $3, $4, 'stats-encrypted', now() + interval '1 hour', $8, 'admin-web', 'admin', true, 'rotate', now() + interval '7 days')`,
      [
        expiredId,
        `stats-expired-${randomUUID()}`,
        fixture.userId,
        statsDeviceId,
        randomUUID(),
        revokedId,
        `stats-revoked-${randomUUID()}`,
        randomUUID(),
      ],
    )

    try {
      const after = await service.getStats()
      expect(after).toEqual(before)
    } finally {
      await admin.query('DELETE FROM auth_refresh_token WHERE id = ANY($1::uuid[])', [
        [expiredId, revokedId],
      ])
    }
  })
})
