import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { createHash, randomUUID } from 'node:crypto'
import { SchedulerRegistry } from '@nestjs/schedule'
import {
  AuthClientPolicyAuditService,
  AuthOrphanSessionPurgeService,
  AuthRefreshLegacyReportService,
  AuthRefreshTokenPgPurgeService,
  PolicyCenterRuntimeCache,
  PolicyCenterService,
} from '@walnut-server/auth'
import {
  AppTechCacheCleanupTaskRunnerService,
  AppTechCacheService,
  AppTechRedisService,
} from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import {
  buildAuthCleanupMetricKey,
  parseAuthCleanupMetricRecord,
  WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WalnutAdminConstAppCronTaskNames } from '@walnut-server/const/app/task'
import {
  AuthMetricsService,
  collectAuthCleanupMetrics,
  MetricsService,
} from '@walnut-server/observability'
import { SysLogAuthPurgeService } from '@walnut-server/system'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AppTechTasksService } from '@/modules/techniques/task/task.service'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * R3-B2 清理任务集成（真实 PG + Redis）：
 * - RT 保留窗口：只删 `expired_at < now - 7d`，窗口内过期行留给「标撤销 + 监控更新」；
 * - 过期撤销批处理：只动 `revoked=false`，返回行供 monitor 更新，第二次 0 行；
 * - 孤儿会话：老且无 RT 行的键删除，新会话 / 有 RT 行 / 年龄未知保留；dry-run 0 写；
 * - `sys_log_auth` 保留期：只删窗口外；RLS 表必须走 system 事务（否则 0 行）；
 * - legacy 报告 / 策略体检只读，DB 行不变；
 * - 锁互斥（runner 真实 Redis SET NX）、失败计数（Redis 记录）、指标读回。
 */

function devId(label: string) {
  const digest = createHash('sha256').update(label).digest('hex').slice(0, 32)
  return `d1_${digest}`
}

function sid() {
  return randomUUID().replaceAll('-', '')
}

function uuidOf(sessionId: string) {
  return `${sessionId.slice(0, 8)}-${sessionId.slice(8, 12)}-${sessionId.slice(12, 16)}-${sessionId.slice(16, 20)}-${sessionId.slice(20, 32)}`
}

describe('r3-b2 清理任务（真实 PG + Redis）', () => {
  let app: INestApplication
  let pgDataSource: DataSource
  let cacheService: AppTechCacheService
  let redis: AppTechRedisService
  let purgeService: AuthRefreshTokenPgPurgeService
  let orphanService: AuthOrphanSessionPurgeService
  let legacyReportService: AuthRefreshLegacyReportService
  let clientPolicyAuditService: AuthClientPolicyAuditService
  let logPurgeService: SysLogAuthPurgeService
  let cleanupRunner: AppTechCacheCleanupTaskRunnerService
  let authMetrics: AuthMetricsService
  let tasksService: AppTechTasksService
  let policyCenter: PolicyCenterService

  const seed = randomUUID().slice(0, 8)
  const unique = (prefix: string) => `${prefix}-${seed}`
  let userId = ''
  const deviceKeys: string[] = []

  async function setCleanupPolicy(patch: {
    rtRetentionDays?: number
    logRetentionDays?: number
    orphanMinAgeMs?: number
    dryRun?: boolean
  }): Promise<void> {
    await policyCenter.updateFamilyValueSystem({
      key: 'auth.cleanup.retention',
      value: { ...WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS, ...patch },
      reason: 'auth-cleanup-it',
    })
    app.get(PolicyCenterRuntimeCache).clear()
  }

  async function insertRt(input: {
    jti: string
    deviceId?: string
    expiredAt: Date
    revoked?: boolean
    sessionId?: string | null
  }) {
    await pgDataSource.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, revoked, session_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.jti,
        userId,
        input.deviceId ?? deviceKeys[0],
        `enc-${input.jti}`,
        input.expiredAt.toISOString(),
        input.revoked ?? false,
        input.sessionId ?? null,
      ],
    )
  }

  async function countRt(jti: string) {
    const rows: Array<{ count: number }> = await pgDataSource.query(
      'SELECT count(*)::int AS count FROM auth_refresh_token WHERE jti = $1',
      [jti],
    )
    return rows[0]?.count ?? 0
  }

  async function readRt(jti: string): Promise<{ revoked: boolean } | null> {
    const rows: Array<{ revoked: boolean }> = await pgDataSource.query(
      'SELECT revoked FROM auth_refresh_token WHERE jti = $1',
      [jti],
    )
    return rows[0] ?? null
  }

  async function insertAuthLog(ageDays: number) {
    const authenticatedAt = new Date(Date.now() - ageDays * 24 * 3600_000)
    await pgDataSource.query(
      `INSERT INTO sys_log_auth
         (user_id, user_name, success, msg, type, authenticated_at)
       VALUES ($1, $2, true, 'cleanup-spec', 'opaque', $3)`,
      [userId, unique('cleanup-log-user'), authenticatedAt.toISOString()],
    )
  }

  async function countOurAuthLogs() {
    const rows: Array<{ count: number }> = await pgDataSource.query(
      'SELECT count(*)::int AS count FROM sys_log_auth WHERE user_name = $1',
      [unique('cleanup-log-user')],
    )
    return rows[0]?.count ?? 0
  }

  async function readCleanupRecord(job: string) {
    const raw = await redis.getClient().get(buildAuthCleanupMetricKey(job))
    return parseAuthCleanupMetricRecord(raw)
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    pgDataSource = getWalnutPgAdminDataSource(app)

    cacheService = app.get(AppTechCacheService)
    redis = app.get(AppTechRedisService)
    purgeService = app.get(AuthRefreshTokenPgPurgeService)
    orphanService = app.get(AuthOrphanSessionPurgeService)
    legacyReportService = app.get(AuthRefreshLegacyReportService)
    clientPolicyAuditService = app.get(AuthClientPolicyAuditService)
    logPurgeService = app.get(SysLogAuthPurgeService)
    cleanupRunner = app.get(AppTechCacheCleanupTaskRunnerService)
    authMetrics = app.get(AuthMetricsService)
    tasksService = app.get(AppTechTasksService)
    policyCenter = app.get(PolicyCenterService)

    const userRows: Array<{ id: string }> = await pgDataSource.query(
      'INSERT INTO sys_user (user_name) VALUES ($1) RETURNING id',
      [unique('cleanup-user')],
    )
    userId = userRows[0]?.id ?? ''

    for (const label of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      const key = devId(`r3-b2-cleanup-${seed}-${label}`)
      deviceKeys.push(key)
      await pgDataSource.query(
        'INSERT INTO sys_device (device_name, device_id, device_info, ip_history) VALUES ($1, $2, $3::jsonb, ARRAY[]::text[])',
        [unique(`cleanup-device-${label}`), key, '{}'],
      )
    }
  })

  afterAll(async () => {
    if (app === undefined) return

    // 只清本 spec 的键：会话按 user 前缀；清理记录按固定 job 键（不 FLUSH）
    if (cacheService !== undefined && userId !== '') {
      await cacheService.delByPattern(`${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:*`)
    }
    if (redis !== undefined) {
      const keys = Object.values(WalnutAdminConstAppCleanupJob).map((job) =>
        buildAuthCleanupMetricKey(job),
      )
      await redis.getClient().unlink(keys)
    }

    if (pgDataSource !== undefined && userId !== '') {
      await pgDataSource.query('DELETE FROM sys_log_auth WHERE user_name = $1', [
        unique('cleanup-log-user'),
      ])
      // RT 行随 sys_user CASCADE 清场
      await pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      await pgDataSource.query('DELETE FROM sys_device WHERE device_name LIKE $1', [
        `${unique('cleanup-device')}%`,
      ])
    }

    await app.close()
  })

  it('cron 任务注册：四个新任务 + RT purge 均在 SchedulerRegistry', () => {
    const registry = app.get(SchedulerRegistry)
    const names = [
      WalnutAdminConstAppCronTaskNames.AUTH_PURGE_ORPHAN_SESSIONS,
      WalnutAdminConstAppCronTaskNames.AUTH_REPORT_LEGACY_RT,
      WalnutAdminConstAppCronTaskNames.AUTH_PURGE_LOGS,
      WalnutAdminConstAppCronTaskNames.AUTH_AUDIT_CLIENT_POLICY,
      WalnutAdminConstAppCronTaskNames.AUTH_DELETE_REFRESH_PG_PURGE,
    ]

    for (const name of names) {
      expect(registry.doesExist('cron', name)).toBe(true)
    }
  })

  it('rt 保留窗口：8 天前删除、1 小时前保留；第二次执行 0 行；指标记录写入', async () => {
    const oldJti = unique('rt-old-8d')
    const recentJti = unique('rt-recent-1h')
    const liveJti = unique('rt-live')

    await insertRt({
      jti: oldJti,
      deviceId: deviceKeys[0],
      expiredAt: new Date(Date.now() - 8 * 24 * 3600_000),
      revoked: true,
    })
    await insertRt({
      jti: recentJti,
      deviceId: deviceKeys[1],
      expiredAt: new Date(Date.now() - 3600_000),
      revoked: true,
    })
    await insertRt({
      jti: liveJti,
      deviceId: deviceKeys[2],
      expiredAt: new Date(Date.now() + 24 * 3600_000),
    })

    const first = await purgeService.purgeExpiredRefreshTokens()
    expect(first).toBeGreaterThanOrEqual(1)
    expect(await countRt(oldJti)).toBe(0)
    expect(await countRt(recentJti)).toBe(1)
    expect(await countRt(liveJti)).toBe(1)

    const record = await readCleanupRecord(WalnutAdminConstAppCleanupJob.PURGE_EXPIRED_RT)
    expect(record?.lastDeleted).toBeGreaterThanOrEqual(1)
    expect(record?.consecutiveFailures).toBe(0)
    expect(record?.dryRun).toBe(false)

    await expect(purgeService.purgeExpiredRefreshTokens()).resolves.toBe(0)
  })

  it('过期撤销批处理：只动 revoked=false 的过期行，返回 monitor 维度；第二次 0 行', async () => {
    const jtiA = unique('revoke-expired-a')
    const jtiB = unique('revoke-expired-b')
    const liveJti = unique('revoke-live')

    await insertRt({
      jti: jtiA,
      deviceId: deviceKeys[3],
      expiredAt: new Date(Date.now() - 7200_000),
    })
    await insertRt({
      jti: jtiB,
      deviceId: deviceKeys[4],
      expiredAt: new Date(Date.now() - 7200_000),
    })
    await insertRt({
      jti: liveJti,
      deviceId: deviceKeys[5],
      expiredAt: new Date(Date.now() + 24 * 3600_000),
    })

    // 走真实 cron 入口（外层锁 + runner 指标），与 shared service 的批处理一起验证
    const revokedCount = await tasksService.deleteExpiredRefreshToken()
    expect(revokedCount).toBeGreaterThanOrEqual(2)
    expect(await readRt(jtiA)).toMatchObject({ revoked: true })
    expect(await readRt(jtiB)).toMatchObject({ revoked: true })
    expect(await readRt(liveJti)).toMatchObject({ revoked: false })

    const record = await readCleanupRecord(WalnutAdminConstAppCleanupJob.DELETE_EXPIRED_RT)
    expect(record?.consecutiveFailures).toBe(0)
    expect(record?.lastDeleted ?? 0).toBeGreaterThanOrEqual(2)

    await expect(tasksService.deleteExpiredRefreshToken()).resolves.toBe(0)
  })

  it('孤儿会话：老且无 RT 行删除；新会话 / 有 RT 行 / 年龄未知保留；dry-run 0 写', async () => {
    const oldOrphanSid = sid()
    const newOrphanSid = sid()
    const withRtSid = sid()
    const unknownAgeSid = sid()
    const dryRunSid = sid()

    const sessionKey = (sessionId: string) =>
      `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:${deviceKeys[0]}:${sessionId}`

    const setSession = async (sessionId: string, createdAt: number | undefined) => {
      await cacheService.set(
        sessionKey(sessionId),
        { authSessionKeyHash: 'hash', createdAt },
        { t: WalnutAdminConstAppCacheType.AUTH, ttl: 3600 },
      )
    }

    await setSession(oldOrphanSid, Date.now() - 2 * 3600_000)
    await setSession(newOrphanSid, Date.now() - 5 * 60_000)
    await setSession(withRtSid, Date.now() - 2 * 3600_000)
    await setSession(unknownAgeSid, undefined)

    await insertRt({
      jti: unique('orphan-with-rt'),
      deviceId: deviceKeys[6],
      expiredAt: new Date(Date.now() + 24 * 3600_000),
      sessionId: uuidOf(withRtSid),
    })

    const deleted = await orphanService.purgeOrphanAuthSessions()
    expect(deleted).toBeGreaterThanOrEqual(1)

    expect(await cacheService.get(sessionKey(oldOrphanSid))).toBeNull()
    expect(await cacheService.get(sessionKey(newOrphanSid))).not.toBeNull()
    expect(await cacheService.get(sessionKey(withRtSid))).not.toBeNull()
    expect(await cacheService.get(sessionKey(unknownAgeSid))).not.toBeNull()

    // dry-run：只报告，不删（会话在 real run 之后创建，确保扫描时仍存在）
    await setSession(dryRunSid, Date.now() - 2 * 3600_000)
    await setCleanupPolicy({ dryRun: true })
    const dryRunCount = await orphanService.purgeOrphanAuthSessions()
    expect(dryRunCount).toBeGreaterThanOrEqual(1)
    expect(await cacheService.get(sessionKey(dryRunSid))).not.toBeNull()

    const dryRunRecord = await readCleanupRecord(
      WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
    )
    expect(dryRunRecord?.dryRun).toBe(true)
    expect(dryRunRecord?.lastDeleted).toBeGreaterThanOrEqual(1)

    await setCleanupPolicy({ dryRun: false })
    await orphanService.purgeOrphanAuthSessions()
    expect(await cacheService.get(sessionKey(dryRunSid))).toBeNull()

    // 最后一次再跑 dry-run，把 Redis 记录恢复成 dryRun=true，供最终指标读回用例断言
    await setCleanupPolicy({ dryRun: true })
    await orphanService.purgeOrphanAuthSessions()
    await setCleanupPolicy({ dryRun: false })
  })

  it('sys_log_auth 保留期：只删 180 天外；system 事务生效；第二次 0 行', async () => {
    await insertAuthLog(200)
    await insertAuthLog(181)
    await insertAuthLog(179)

    const deleted = await logPurgeService.purgeAuthLogs()
    expect(deleted).toBeGreaterThanOrEqual(2)
    expect(await countOurAuthLogs()).toBe(1)

    const record = await readCleanupRecord(WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS)
    expect(record?.lastDeleted).toBeGreaterThanOrEqual(2)
    expect(record?.consecutiveFailures).toBe(0)

    await expect(logPurgeService.purgeAuthLogs()).resolves.toBe(0)

    // dry-run：只报数，行保留
    await insertAuthLog(200)
    await setCleanupPolicy({ dryRun: true })
    const wouldDelete = await logPurgeService.purgeAuthLogs()
    expect(wouldDelete).toBeGreaterThanOrEqual(1)
    expect(await countOurAuthLogs()).toBe(2)
    await setCleanupPolicy({ dryRun: false })
  })

  it('legacy RT 报告：只读，计数不减；指标 lastDeleted 为发现数', async () => {
    const activeJti = unique('legacy-active')
    const expiredJti = unique('legacy-expired')

    await insertRt({
      jti: activeJti,
      deviceId: deviceKeys[6],
      expiredAt: new Date(Date.now() + 24 * 3600_000),
      revoked: true,
      sessionId: null,
    })
    await insertRt({
      jti: expiredJti,
      deviceId: deviceKeys[7],
      expiredAt: new Date(Date.now() - 24 * 3600_000),
      revoked: true,
      sessionId: null,
    })

    const before = await legacyReportService.reportLegacyRtRows()
    expect(before).toBeGreaterThanOrEqual(2)
    // 只读：行数不变
    expect(await countRt(activeJti)).toBe(1)
    expect(await countRt(expiredJti)).toBe(1)
    expect(await legacyReportService.reportLegacyRtRows()).toBe(before)

    const record = await readCleanupRecord(WalnutAdminConstAppCleanupJob.REPORT_LEGACY_RT)
    expect(record?.lastDeleted).toBe(before)
  })

  it('auth_client_policy 体检：只报告不修改（临时摘掉 CHECK 造脏行）', async () => {
    await pgDataSource.query(
      'ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type',
    )
    await pgDataSource.query(
      'ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_max_sessions',
    )
    await pgDataSource.query(
      'ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_max_sessions_positive',
    )
    await pgDataSource.query(
      'ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_absolute_ttl_positive',
    )

    try {
      await pgDataSource.query(
        `INSERT INTO auth_client_policy
           (realm, client_type, max_sessions, absolute_ttl_seconds, version)
         VALUES ('admin', 'bogus-client', 0, -1, 1)`,
      )

      const discovered = await clientPolicyAuditService.auditClientPolicyRows()
      expect(discovered).toBe(1)

      const rows: Array<{
        client_type: string
        max_sessions: number
        absolute_ttl_seconds: number
      }> = await pgDataSource.query(
        "SELECT client_type, max_sessions, absolute_ttl_seconds FROM auth_client_policy WHERE client_type = 'bogus-client'",
      )
      expect(rows).toEqual([
        { client_type: 'bogus-client', max_sessions: 0, absolute_ttl_seconds: -1 },
      ])
    } finally {
      await pgDataSource.query("DELETE FROM auth_client_policy WHERE client_type = 'bogus-client'")
      await pgDataSource.query(
        `ALTER TABLE auth_client_policy
           ADD CONSTRAINT ck_client_policy_client_type
           CHECK (client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app'))`,
      )
      await pgDataSource.query(
        `ALTER TABLE auth_client_policy
           ADD CONSTRAINT ck_client_policy_max_sessions CHECK (max_sessions > 0)`,
      )
      await pgDataSource.query(
        `ALTER TABLE auth_client_policy
           ADD CONSTRAINT ck_client_policy_max_sessions_positive
           CHECK (max_sessions IS NULL OR max_sessions > 0)`,
      )
      await pgDataSource.query(
        `ALTER TABLE auth_client_policy
           ADD CONSTRAINT ck_client_policy_absolute_ttl_positive
           CHECK (absolute_ttl_seconds IS NULL OR absolute_ttl_seconds > 0)`,
      )
    }
  })

  it('并发锁：同一任务 Promise.all 两次，恰好一次执行、一次 null（真实 Redis）', async () => {
    const task = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return 3
    })

    const [a, b] = await Promise.all([
      cleanupRunner.run({
        job: WalnutAdminConstAppCleanupJob.REPORT_LEGACY_RT,
        dryRun: false,
        lockTtlSeconds: 60,
        task,
      }),
      cleanupRunner.run({
        job: WalnutAdminConstAppCleanupJob.REPORT_LEGACY_RT,
        dryRun: false,
        lockTtlSeconds: 60,
        task,
      }),
    ])

    const results = [a, b]
    expect(results.filter((item) => item === null)).toHaveLength(1)
    expect(results.filter((item) => item !== null && !item.failed)).toHaveLength(1)
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('失败计数：任务抛错不向上抛；连续失败 +1，下次成功归零（真实 Redis）', async () => {
    const job = WalnutAdminConstAppCleanupJob.AUDIT_CLIENT_POLICY

    const failed = await cleanupRunner.run({
      job,
      dryRun: false,
      useLock: false,
      task: async () => {
        throw new Error('injected cleanup failure')
      },
    })

    expect(failed?.failed).toBe(true)
    expect(failed?.consecutiveFailures).toBe(1)

    const recovered = await cleanupRunner.run({
      job,
      dryRun: false,
      useLock: false,
      task: async () => 0,
    })

    expect(recovered?.failed).toBe(false)
    expect(recovered?.consecutiveFailures).toBe(0)

    const record = await readCleanupRecord(job)
    expect(record?.consecutiveFailures).toBe(0)
  })

  it('指标读回：api collector 从 Redis 记录 set Gauge（dry-run 可见）', async () => {
    // dry-run 用例已把 orphan job 记录写成 dryRun=true
    await collectAuthCleanupMetrics(redis.getClient(), authMetrics)

    const text = await app.get(MetricsService).render()

    expect(text).toContain('walnut_auth_cleanup_dry_run')
    expect(text).toContain(`cleanup_job="${WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS}"`)
    expect(text).toMatch(
      new RegExp(
        `walnut_auth_cleanup_dry_run\\{cleanup_job="${WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS}"\\} 1`,
      ),
    )
  })
})
