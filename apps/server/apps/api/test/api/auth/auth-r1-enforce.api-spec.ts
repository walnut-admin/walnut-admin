/* eslint-disable turbo/no-undeclared-env-vars -- 本文件用进程级 env 验证两个强制开关的真实配置接线，afterAll 还原 */
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as process from 'node:process'
import {
  AuthAuditService,
  AuthPolicyService,
  AuthSessionService,
  SessionMaintenanceService,
} from '@walnut-server/auth'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * 真实 PG/Redis：强制开关 × 存量跨端/跨域会话 × 清理 CLI 后端。
 * 覆盖 40121 拒绝、dry-run 不写、apply 只撤目标、幂等、重新登录与会话列表、observe 回滚。
 * 开关是进程级 env：本文件在 createApiApp() 之前写入、afterAll 还原；回滚用例在
 * AuthPolicyService 实例上 mock is*Enforced（env→boolean 接线由 config 单测覆盖）。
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

describe('强制开关 × 存量会话清理（真实 HTTP + PG/Redis）', () => {
  let app: NestExpressApplication
  let fixture: WalnutRootUserFixture

  /** legacy 行：登录后由 SQL 改成跨域旧行 */
  let legacyClient: WalnutApiClient
  /** 对照组：正常会话，用于「只撤目标」与会话列表断言 */
  let controlClient: WalnutApiClient
  /** 清理后重新登录 */
  let reloginClient: WalnutApiClient
  /** 回滚用例（关掉开关后 legacy 行可继续刷新） */
  let rollbackClient: WalnutApiClient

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

  /** 模拟滚动升级前写下的跨域/跨端旧行（行级快照，不改用户） */
  async function makeLegacy(client: WalnutApiClient): Promise<LegacyRow> {
    const [row] = await rowsOf(client)
    if (row === undefined) {
      throw new Error('[auth-r1-enforce] expected an active RT row after login')
    }
    await client.pgDataSource.query(
      `UPDATE auth_refresh_token
          SET client_type = 'miniapp', realm = 'app'
        WHERE id = $1`,
      [row.id],
    )
    return { ...row, client_type: 'miniapp', realm: 'app' }
  }

  beforeAll(async () => {
    // 两个强制开关必须在 ConfigModule 的 registerAs 工厂第一次求值之前落到 process.env
    process.env.AUTH_REALM_ENFORCE = 'true'
    process.env.AUTH_CLIENT_ENFORCE = 'true'

    app = await createApiApp()
    legacyClient = await WalnutApiClient.create(app)
    controlClient = await WalnutApiClient.create(app)
    reloginClient = await WalnutApiClient.create(app)
    rollbackClient = await WalnutApiClient.create(app)
    deviceIds.push(
      legacyClient.deviceId,
      controlClient.deviceId,
      reloginClient.deviceId,
      rollbackClient.deviceId,
    )

    fixture = await registerRootUserFixture(app, controlClient.pgDataSource, `auth-r1-${seed8}`)

    await loginClient(legacyClient)
    await loginClient(controlClient)
    await loginClient(rollbackClient)
  })

  afterAll(async () => {
    Reflect.deleteProperty(process.env, 'AUTH_REALM_ENFORCE')
    Reflect.deleteProperty(process.env, 'AUTH_CLIENT_ENFORCE')

    if (app !== undefined) {
      const admin = controlClient.pgDataSource
      await admin.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(admin, fixture)
      await admin.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await controlClient.cleanupWalnutCacheKeys(seed8, fixture.userId, ...deviceIds)
    }

    await app?.close()
  })

  it('enforce：跨域旧行的 refresh → 40121，且不轮换（旧行仍现役）', async () => {
    const legacy = await makeLegacy(legacyClient)

    const res = await legacyClient.root('POST', legacyClient.apiPath('/auth/refresh'))
    const body = bodyOf<unknown>(res)

    expect(body.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH)

    const [row] = (await rowsOf(legacyClient)).filter((item) => item.id === legacy.id)
    expect(row?.revoked).toBe(false)
  })

  it('preview（dry-run）：识别 legacy 行、不写库、输出不含 jti', async () => {
    const service = app.get(SessionMaintenanceService)
    const [legacy] = await rowsOf(legacyClient)
    if (legacy?.session_id == null) {
      throw new Error('[auth-r1-enforce] legacy row should carry session_id')
    }

    const report = await service.preview({ userId: fixture.userId })

    expect(report.total).toBeGreaterThanOrEqual(1)
    expect(report.rows.some((row) => row.id === legacy.id)).toBe(true)
    expect(report.userIds).toContain(fixture.userId)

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

  it('回滚：开关按回 observe 后，同一形态的 legacy 行 refresh 恢复成功', async () => {
    const legacy = await makeLegacy(rollbackClient)
    // K4：旧开关的读取与判定已收进 admission policy（JWT / refresh / login 同源），
    // 回滚 spy 必须打在 policy 上，而不是客户端策略解析器。
    const policy = app.get(AuthPolicyService)
    const realmSpy = vi.spyOn(policy, 'isRealmEnforced').mockReturnValue(false)
    const clientSpy = vi.spyOn(policy, 'isClientEnforced').mockReturnValue(false)

    try {
      const res = await rollbackClient.root('POST', rollbackClient.apiPath('/auth/refresh'))
      expectOk(res, 'rollback refresh')
      expect(bodyOf<{ accessToken: string }>(res).data.accessToken.length).toBeGreaterThan(0)
    } finally {
      realmSpy.mockRestore()
      clientSpy.mockRestore()
    }

    // 轮换后旧行已撤销（refresh 真的走到了写腿，不是被别的分支放过）
    const after = (await rowsOf(rollbackClient)).find((row) => row.id === legacy.id)
    expect(after?.revoked).toBe(true)
    expect(after?.revoke_reason).toBe(WalnutAdminConstRevokeRTType.rotate)
  })
})
