import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { AuthSessionService, SessionMaintenanceService } from '@walnut-server/auth'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * 存量会话维护的清理收敛（真实 PG + Redis）：
 * - 历史待清理行 >1000（含最早的两行，旧 LIMIT 1000 倒序窗口会漏）；
 * - 最早行模拟 Redis 持续失败 → 保留待清理标记，其余 1005 行成功并清标记；
 * - 普通管理员 forceQuitOnline 行（标记 false）不被重放；
 * - 成功删除真实 Redis 会话键；再次 apply 只重试失败行并收敛，第三次 0 重试；
 * - 新撤销 legacy 行的 pending 标记在失败时保留、下次成功清掉。
 */

describe('session maintenance：待清理标记收敛（真实 PG + Redis）', () => {
  let app: INestApplication
  let pg: DataSource
  let service: SessionMaintenanceService
  let sessionService: AuthSessionService
  let cacheService: AppTechCacheService
  let userId = ''
  let deviceId = ''
  const runSeed = randomUUID().slice(0, 8)
  const redisKeys: string[] = []

  function sessionCacheKey(targetUserId: string, targetDeviceId: string, sessionId: string) {
    return `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${targetUserId}:${targetDeviceId}:${sessionId.replaceAll('-', '').toLowerCase()}`
  }

  async function seedLegacyWriterMeta() {
    userId = randomUUID()
    deviceId = `d1_${randomUUID().replaceAll('-', '')}`
    await pg.query(`INSERT INTO sys_user (id, user_name) VALUES ($1, $2)`, [
      userId,
      `sm-retry-${runSeed}-user`,
    ])
    await pg.query(
      `INSERT INTO sys_device (device_name, device_id, device_info, ip_history)
       VALUES ($1, $2, '{}'::jsonb, '{}'::text[])`,
      [`sm-retry-${runSeed}-device`, deviceId],
    )
  }

  async function insertRevokedRow(input: {
    jti: string
    sessionId: string
    createdAt: string
    pending: boolean
    revokeReason?: string
  }) {
    const id = randomUUID()
    await pg.query(
      `INSERT INTO auth_refresh_token
         (id, jti, user_id, device_id, encrypted_token, expired_at, revoked, revoke_reason,
          session_id, client_type, legacy_session_cleanup_pending, created_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', true, $6, $7, 'admin-web', $8, $9)`,
      [
        id,
        input.jti,
        userId,
        deviceId,
        `enc-${input.jti}`,
        input.revokeReason ?? 'forceQuitOnline',
        input.sessionId,
        input.pending,
        input.createdAt,
      ],
    )
    return id
  }

  async function pendingOf(id: string): Promise<boolean | null> {
    const rows = await pg.query(
      'SELECT legacy_session_cleanup_pending AS pending FROM auth_refresh_token WHERE id = $1',
      [id],
    )
    return rows[0] === undefined ? null : (rows[0].pending as boolean)
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    pg = getWalnutPgAdminDataSource(app)
    service = app.get(SessionMaintenanceService)
    sessionService = app.get(AuthSessionService)
    cacheService = app.get(AppTechCacheService)
    await seedLegacyWriterMeta()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    for (const key of redisKeys) {
      await cacheService.del(key).catch(() => undefined)
    }
    await pg.query('DELETE FROM sys_user WHERE id = $1', [userId])
    await pg.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
    await app.close()
  })

  it('超过 1000 行历史待清理：最早失败行保留标记，其余成功清标记；普通 forceQuitOnline 不被重放；收敛后幂等', async () => {
    const oldestSessionId = randomUUID()
    const realKeySessionId = randomUUID()
    const normalSessionId = randomUUID()
    const prefix = `sm-retry-${runSeed}`

    const oldestId = await insertRevokedRow({
      jti: `${prefix}-oldest`,
      sessionId: oldestSessionId,
      createdAt: '2026-01-01T00:00:00.000Z',
      pending: true,
    })
    const realKeyId = await insertRevokedRow({
      jti: `${prefix}-real-key`,
      sessionId: realKeySessionId,
      createdAt: '2026-01-02T00:00:00.000Z',
      pending: true,
    })
    // 普通管理员 forceQuitOnline 行：判据不异常且 pending=false，不在重试扫描面
    const normalId = await insertRevokedRow({
      jti: `${prefix}-normal`,
      sessionId: normalSessionId,
      createdAt: '2025-12-01T00:00:00.000Z',
      pending: false,
    })
    // 1004 条更晚的历史待清理行（总计 1006 > 1000）
    await pg.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, revoked, revoke_reason,
          session_id, client_type, legacy_session_cleanup_pending, created_at)
       SELECT $1 || '-bulk-' || g, $2, $3, 'enc-bulk', now() + interval '1 hour', true,
              'forceQuitOnline', gen_random_uuid(), 'admin-web', true,
              '2026-02-01T00:00:00.000Z'::timestamptz
         FROM generate_series(1, 1004) g`,
      [prefix, userId, deviceId],
    )

    // 真实 Redis 会话键：成功清理后必须被删除
    const realKey = sessionCacheKey(userId, deviceId, realKeySessionId)
    redisKeys.push(realKey)
    await cacheService.set(
      realKey,
      { marker: 'sm' },
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: 3600 },
    )

    const calls: Array<{ userId: string; deviceId: string; sessionId: string }> = []
    const failing = new Set<string>([oldestSessionId])
    vi.spyOn(sessionService, 'revokeSession').mockImplementation(
      async (targetUserId, targetDeviceId, sessionId) => {
        calls.push({
          userId: targetUserId,
          deviceId: targetDeviceId ?? '',
          sessionId: sessionId ?? '',
        })
        if (sessionId !== undefined && failing.has(sessionId)) {
          throw new Error('simulated redis outage for oldest row')
        }
        if (sessionId !== undefined && targetDeviceId !== undefined) {
          await cacheService.del(sessionCacheKey(targetUserId, targetDeviceId, sessionId))
        }
      },
    )

    const first = await service.apply({})
    expect(first.revoked).toBe(0)
    expect(first.sessionKeysRetried).toBe(1005)
    expect(first.sessionKeyDeleteFailures).toBe(1)
    expect(first.failedSessionKeys).toEqual([{ userId, deviceId, sessionId: oldestSessionId }])
    expect(await pendingOf(oldestId)).toBe(true)
    expect(await pendingOf(realKeyId)).toBe(false)
    expect(await pendingOf(normalId)).toBe(false)
    await expect(cacheService.get(realKey)).resolves.toBeNull()
    expect(calls.some((call) => call.sessionId === normalSessionId)).toBe(false)
    expect(calls.filter((call) => call.sessionId === oldestSessionId)).toHaveLength(3)

    // 失败行重试成功：只处理仍待清理的最早行，并清标记
    failing.clear()
    const callsBeforeRetry = calls.length
    const second = await service.apply({})
    expect(second.sessionKeysRetried).toBe(1)
    expect(second.sessionKeyDeleteFailures).toBe(0)
    expect(await pendingOf(oldestId)).toBe(false)
    expect(calls.slice(callsBeforeRetry).map((call) => call.sessionId)).toEqual([oldestSessionId])

    // 第三次：无待清理行，幂等 0 重试
    const callsBeforeThird = calls.length
    const third = await service.apply({})
    expect(third.sessionKeysRetried).toBe(0)
    expect(third.sessionKeyDeleteFailures).toBe(0)
    expect(await pendingOf(oldestId)).toBe(false)
    expect(calls.length).toBe(callsBeforeThird)
  })

  it('新撤销 legacy 行：会话键失败保留 pending 标记，下次 apply 自动重试并清标记', async () => {
    const sessionId = randomUUID()
    const id = randomUUID()
    // 维护任务只识别四端之外的存量 client_type；正常写入受 CHECK 约束，
    // 这里临时摘除 CHECK 造一条 legacy 行，finally 恢复（测试库隔离、串行执行）。
    await pg.query('ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type')
    try {
      await pg.query(
        `INSERT INTO auth_refresh_token
           (id, jti, user_id, device_id, encrypted_token, expired_at, revoked, session_id, client_type)
         VALUES ($1, $2, $3, $4, $5, now() + interval '1 hour', false, $6, 'admin-mobile')`,
        [id, `sm-retry-${runSeed}-new-legacy`, userId, deviceId, `enc-${sessionId}`, sessionId],
      )

      let fail = true
      const calls: string[] = []
      vi.spyOn(sessionService, 'revokeSession').mockImplementation(
        async (_targetUserId, _targetDeviceId, targetSessionId) => {
          calls.push(targetSessionId ?? '')
          if (fail) throw new Error('simulated redis outage on first apply')
        },
      )

      const first = await service.apply({})
      expect(first.revoked).toBe(1)
      expect(first.sessionKeysRevoked).toBe(0)
      expect(first.sessionKeyDeleteFailures).toBe(1)
      expect(await pendingOf(id)).toBe(true)

      fail = false
      const second = await service.apply({})
      expect(second.revoked).toBe(0)
      expect(second.sessionKeysRetried).toBe(1)
      expect(second.sessionKeyDeleteFailures).toBe(0)
      expect(await pendingOf(id)).toBe(false)
      expect(calls).toContain(sessionId)
    } finally {
      await pg.query('DELETE FROM auth_refresh_token WHERE id = $1', [id])
      await pg.query(
        `ALTER TABLE auth_refresh_token
           ADD CONSTRAINT ck_rt_client_type
           CHECK (client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app'))`,
      )
    }
  })
})
