import type { INestApplication } from '@nestjs/common'
import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { AppSettingRepositoryService, AppSettingService } from '@walnut-server/app-domain'
import {
  AuthOrphanSessionPurgeService,
  AuthRefreshSharedService,
  AuthRefreshTokenPgPurgeService,
  evaluateObservationWindow,
  PolicyCenterObservationService,
  PolicyCenterRepositoryService,
  PolicyCenterRuntimeCache,
  PolicyCenterService,
} from '@walnut-server/auth'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheService,
  AppTechRedisService,
} from '@walnut-server/cache'
import { ENV_ENTRY_BY_NAME, RETIRED_ENV_NAMES, RETIRED_ENV_REGISTRY } from '@walnut-server/config'
import { buildAuthConfig } from '@walnut-server/config/modules/auth.config'
import { formatAuthRuntimeSummary } from '@walnut-server/config/utils/auth-runtime-summary'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import {
  buildAuthCleanupMetricKey,
  resolveAuthCleanupConfig,
  resolveAuthCleanupConfigWithPolicy,
  WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { SysUserDeviceRepositoryService, SysUserDeviceSharedService } from '@walnut-server/identity'
import {
  AUTH_EVENT_BUS_DEFAULTS,
  AUTH_METRIC_NAMES,
  AuthEventBusService,
  MetricsService,
  normalizePublishTimeoutMs,
  normalizeSocketReconcileIntervalMs,
  resolveAuthEventBusChannel,
  resolveAuthEventBusConfig,
  resolveInstanceId,
  resolveInstanceRole,
} from '@walnut-server/observability'
import {
  isRiskThresholdPolicyValueStricter,
  normalizeRiskThresholdPolicyValue,
  SecurityRiskConfigService,
  WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS,
} from '@walnut-server/security'
import { SysLogAuthPurgeService } from '@walnut-server/system'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SocketReconcileService } from '@/socket/socket-reconcile.service'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * Policy Center 运行期消费者集成（真实 PG + Redis + 全量 AppModule）：
 * - observe / enforce / expired observe / 安全族拒绝 / 损坏值 / 读取失败；
 * - 决策指标 + 去重日志 + 运行期缓存写入后失效（值更新 / rollback / mode）；
 * - 清理保留期边界（min/max/dryRun/observe）、风险与观察阈值边界、会话运行时与设备信任；
 * - 事件总线 / socket reconcile 调参边界、env 退休 / 实例身份派生 / 启动摘要；
 * - legacy app_setting 读回落移除、APP:SETTING 投影唯一来源。
 */

const KEYS = [
  'auth.cleanup.retention',
  'auth.observation.thresholds',
  'auth.risk.thresholds',
  'auth.session.runtime',
  'auth.event-bus.tunables',
  'app.auth.opaque',
  'app.auth.mfa',
] as const
const ACTOR = {
  userId: '00000000-0000-4000-8000-000000000099',
  userName: 'policy-runtime-consumers-it',
  realm: 'admin',
}
const UNKNOWN = 'unknown'

function daysFromBase(base: Date, date: Date): number {
  return (date.getTime() - base.getTime()) / 86_400_000
}

describe('Policy Center runtime consumers (real PG + Redis)', () => {
  let app: INestApplication
  let adminPg: DataSource
  let policyCenter: PolicyCenterService
  let runtime: IPolicyRuntimeResolver
  let metricsService: MetricsService
  let observation: PolicyCenterObservationService
  let riskConfig: SecurityRiskConfigService
  let purgeService: AuthRefreshTokenPgPurgeService
  let orphanService: AuthOrphanSessionPurgeService
  let logPurgeService: SysLogAuthPurgeService
  let refreshShared: AuthRefreshSharedService
  let deviceRepo: SysUserDeviceRepositoryService
  let deviceShared: SysUserDeviceSharedService
  let eventBus: AuthEventBusService
  let socketReconcile: SocketReconcileService
  let cacheService: AppTechCacheService
  let cacheSettings: AppTechCacheAppSettingsService
  let settingRepo: AppSettingRepositoryService
  let settingService: AppSettingService
  let redis: AppTechRedisService

  let userId = ''
  let deviceId = ''
  let logUser = ''
  let genericSettingKey = ''
  const seed = randomUUID().slice(0, 8)

  async function cleanupPolicyState(): Promise<void> {
    await adminPg.query('DELETE FROM sys_policy_revision WHERE policy_key = ANY($1::text[])', [
      KEYS,
    ])
    await adminPg.query('DELETE FROM sys_policy_value WHERE policy_key = ANY($1::text[])', [KEYS])
    await adminPg.query('DELETE FROM sys_policy_mode WHERE policy_key = ANY($1::text[])', [KEYS])
    await adminPg.query('DELETE FROM app_setting WHERE setting_key = ANY($1::text[])', [KEYS])
    if (genericSettingKey !== '') {
      await adminPg.query('DELETE FROM app_setting WHERE setting_key = $1', [genericSettingKey])
    }
    app.get(PolicyCenterRuntimeCache).clear()
  }

  async function cleanupFixtures(): Promise<void> {
    if (userId !== '') {
      await adminPg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
      await cacheService.delByPattern(`${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:*`)
    }
    if (logUser !== '') {
      await adminPg.query('DELETE FROM sys_log_auth WHERE user_name = $1', [logUser])
    }
    await adminPg.query('DELETE FROM sys_log_auth WHERE msg = $1', [`runtime-consumers-${seed}`])
  }

  async function setValue(key: string, value: unknown): Promise<void> {
    await policyCenter.updateFamilyValueSystem({ key, value, reason: 'runtime consumers test' })
  }

  async function setMode(
    key: string,
    mode: 'enforce' | 'observe',
    expiresAt?: Date,
  ): Promise<void> {
    const rows: Array<{ version: number }> = await adminPg.query(
      `SELECT version FROM sys_policy_mode WHERE policy_key = $1 AND scope_key = '{}'`,
      [key],
    )
    const expectedVersion = rows[0]?.version ?? 0
    await policyCenter.updateMode({
      policyKey: key,
      mode,
      ...(mode === 'observe'
        ? { expiresAt: (expiresAt ?? new Date(Date.now() + 5 * 60_000)).toISOString() }
        : {}),
      expectedVersion,
      reason: 'runtime consumers mode test',
      actor: ACTOR,
    })
  }

  async function expireMode(key: string): Promise<void> {
    await adminPg.query(
      `UPDATE sys_policy_mode SET expires_at = now() - interval '1 second'
        WHERE policy_key = $1 AND scope_key = '{}'`,
      [key],
    )
  }

  async function corruptValue(key: string, value = '"corrupt"'): Promise<void> {
    await adminPg.query('UPDATE sys_policy_value SET value = $2::jsonb WHERE policy_key = $1', [
      key,
      value,
    ])
  }

  async function metricValue(labels: Record<string, string>): Promise<number> {
    const metric = metricsService
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.policyRuntimeDecisions)
    const data = (await metric?.get()) as
      | { values?: Array<{ labels: Record<string, string>; value: number }> }
      | undefined
    return (data?.values ?? [])
      .filter((entry) =>
        Object.entries(labels).every(([name, value]) => entry.labels[name] === value),
      )
      .reduce((sum, entry) => sum + entry.value, 0)
  }

  function runtimeLogLines(spy: { mock: { calls: unknown[][] } }): string[] {
    return spy.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes('[PolicyCenterRuntime]'))
  }

  async function insertRt(jti: string, ageDays: number): Promise<void> {
    await adminPg.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, revoked, session_id)
       VALUES ($1, $2, $3, $4, $5, true, NULL)`,
      [
        jti,
        userId,
        deviceId,
        `enc-${jti}`,
        new Date(Date.now() - ageDays * 86_400_000).toISOString(),
      ],
    )
  }

  async function rtExists(jti: string): Promise<boolean> {
    const rows: Array<{ count: number }> = await adminPg.query(
      'SELECT count(*)::int AS count FROM auth_refresh_token WHERE jti = $1',
      [jti],
    )
    return (rows[0]?.count ?? 0) > 0
  }

  async function insertAuthLog(ageDays: number): Promise<void> {
    await adminPg.query(
      `INSERT INTO sys_log_auth (user_id, user_name, success, msg, type, authenticated_at)
       VALUES ($1, $2, true, $3, 'opaque', $4)`,
      [
        userId,
        logUser,
        `runtime-consumers-${seed}`,
        new Date(Date.now() - ageDays * 86_400_000).toISOString(),
      ],
    )
  }

  async function countAuthLogs(): Promise<number> {
    const rows: Array<{ count: number }> = await adminPg.query(
      'SELECT count(*)::int AS count FROM sys_log_auth WHERE user_name = $1 AND msg = $2',
      [logUser, `runtime-consumers-${seed}`],
    )
    return rows[0]?.count ?? 0
  }

  function sessionKey(sessionId: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:${deviceId}:${sessionId}`
  }

  async function putSession(sessionId: string, createdAt: number): Promise<void> {
    await cacheService.set(
      sessionKey(sessionId),
      { authSessionKeyHash: 'hash', createdAt },
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: 3600 },
    )
  }

  async function appSettingsRecord(): Promise<Record<string, string>> {
    const value: unknown = await cacheSettings.getAppSettings()
    return (value ?? {}) as Record<string, string>
  }

  async function sessionExists(sessionId: string): Promise<boolean> {
    return (await cacheService.get(sessionKey(sessionId))) !== null
  }

  async function resolveGrace(): Promise<number> {
    return (
      refreshShared as unknown as { resolveReuseGraceSeconds: () => Promise<number> }
    ).resolveReuseGraceSeconds()
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    adminPg = getWalnutPgAdminDataSource(app)
    policyCenter = app.get(PolicyCenterService)
    runtime = app.get<IPolicyRuntimeResolver>(WALNUT_ADMIN_POLICY_RUNTIME)
    metricsService = app.get(MetricsService)
    observation = app.get(PolicyCenterObservationService)
    riskConfig = app.get(SecurityRiskConfigService)
    purgeService = app.get(AuthRefreshTokenPgPurgeService)
    orphanService = app.get(AuthOrphanSessionPurgeService)
    logPurgeService = app.get(SysLogAuthPurgeService)
    refreshShared = app.get(AuthRefreshSharedService)
    deviceRepo = app.get(SysUserDeviceRepositoryService)
    deviceShared = app.get(SysUserDeviceSharedService)
    eventBus = app.get(AuthEventBusService)
    socketReconcile = app.get(SocketReconcileService)
    cacheService = app.get(AppTechCacheService)
    cacheSettings = app.get(AppTechCacheAppSettingsService)
    settingRepo = app.get(AppSettingRepositoryService)
    settingService = app.get(AppSettingService)
    redis = app.get(AppTechRedisService)

    const suffix = randomUUID().slice(0, 8)
    const userRows: Array<{ id: string }> = await adminPg.query(
      'INSERT INTO sys_user (user_name) VALUES ($1) RETURNING id',
      [`runtime-consumers-${suffix}`],
    )
    userId = userRows[0]!.id
    deviceId = `d1_${randomUUID().replaceAll('-', '').slice(0, 32)}`
    logUser = `runtime-consumers-log-${suffix}`
    genericSettingKey = `runtime-consumers.generic.${suffix}`

    await adminPg.query(
      `INSERT INTO sys_device (device_name, device_id, device_info, ip_history)
       VALUES ($1, $2, $3::jsonb, ARRAY[]::text[])`,
      [`runtime-consumers-device-${suffix}`, deviceId, '{}'],
    )
    await adminPg.query(
      `INSERT INTO sys_user_device (user_id, device_id, device_name, trusted, trusted_expired_at)
       VALUES ($1, $2, $3, false, NULL)`,
      [userId, deviceId, `runtime-consumers-ud-${suffix}`],
    )
    await cleanupPolicyState()
  })

  beforeEach(async () => {
    await cleanupPolicyState()
    await cleanupFixtures()
    await adminPg.query(
      'UPDATE sys_user_device SET trusted = false, trusted_expired_at = NULL WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
  })

  afterAll(async () => {
    if (app === undefined) return
    await cleanupPolicyState().catch(() => undefined)
    await cleanupFixtures().catch(() => undefined)
    if (redis !== undefined) {
      const jobs = [
        WalnutAdminConstAppCleanupJob.PURGE_EXPIRED_RT,
        WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS,
        WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS,
      ]
      await redis
        .getClient()
        .unlink(jobs.map((job) => buildAuthCleanupMetricKey(job)))
        .catch(() => undefined)
    }
    if (genericSettingKey !== '') {
      await adminPg
        .query('DELETE FROM app_setting WHERE setting_key = $1', [genericSettingKey])
        .catch(() => undefined)
    }
    if (deviceId !== '') {
      await adminPg
        .query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
        .catch(() => undefined)
    }
    if (userId !== '') {
      await adminPg.query('DELETE FROM sys_user WHERE id = $1', [userId]).catch(() => undefined)
    }
    await app.close()
  })

  it('运行期决策：安全族/未知键拒绝、observe would_apply/would_deny、失效/读取失败回落、指标与去重日志', async () => {
    const baseline = { ...WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS }
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const warnSpy = vi.spyOn(Logger.prototype, 'warn')
    try {
      // 安全族 / 未登记键：不读 DB、永不应用候选值；指标 policy_key 归一 unknown
      const unknownBefore = await metricValue({
        policy_key: UNKNOWN,
        decision: 'fallback',
        reason: 'key_not_preview_eligible',
      })
      const security = await runtime.resolveRuntimePolicy('app.auth.mfa', {
        baseline: { methodsRequiredCount: 1 },
      })
      const unknownKey = await runtime.resolveRuntimePolicy('auth.not.registered', {
        baseline: 1,
      })
      expect(security).toMatchObject({
        value: { methodsRequiredCount: 1 },
        candidate: null,
        decision: 'fallback',
        reason: 'key_not_preview_eligible',
        changed: false,
      })
      expect(unknownKey).toMatchObject({
        value: 1,
        candidate: null,
        decision: 'fallback',
        reason: 'key_not_preview_eligible',
      })
      expect(
        await metricValue({
          policy_key: UNKNOWN,
          decision: 'fallback',
          reason: 'key_not_preview_eligible',
        }),
      ).toBe(unknownBefore + 2)

      // observe：候选不生效但记录 would_apply + 指标/日志（版本/模式/决策/原因，不含值）
      const candidate = {
        rtRetentionDays: 1,
        logRetentionDays: 30,
        orphanMinAgeMs: 60_000,
        dryRun: true,
      }
      await setValue('auth.cleanup.retention', candidate)
      await setMode('auth.cleanup.retention', 'observe')
      const observeMetricBefore = await metricValue({
        policy_key: 'auth.cleanup.retention',
        version: '1',
        mode: 'observe',
        decision: 'would_apply',
        reason: 'observe_would_apply',
      })
      const observed = await runtime.resolveRuntimePolicy<Record<string, unknown>>(
        'auth.cleanup.retention',
        { baseline },
      )
      expect(observed).toMatchObject({
        value: baseline,
        candidate,
        mode: 'observe',
        configuredMode: 'observe',
        decision: 'would_apply',
        reason: 'observe_would_apply',
        changed: true,
        version: 1,
      })
      expect(
        await metricValue({
          policy_key: 'auth.cleanup.retention',
          version: '1',
          mode: 'observe',
          decision: 'would_apply',
          reason: 'observe_would_apply',
        }),
      ).toBe(observeMetricBefore + 1)
      const observeLines = runtimeLogLines(logSpy)
      expect(observeLines.length).toBeGreaterThanOrEqual(1)
      expect(observeLines[0]).toContain(
        'key=auth.cleanup.retention version=1 mode=observe decision=would_apply reason=observe_would_apply',
      )
      expect(observeLines[0]).not.toContain('rtRetentionDays')
      expect(observeLines[0]).not.toContain('30')

      // 同样签名再去重：日志不重复，指标仍累加
      app.get(PolicyCenterRuntimeCache).clear()
      const logCountBefore = runtimeLogLines(logSpy).length
      await runtime.resolveRuntimePolicy('auth.cleanup.retention', { baseline })
      expect(runtimeLogLines(logSpy).length).toBe(logCountBefore)
      expect(
        await metricValue({
          policy_key: 'auth.cleanup.retention',
          version: '1',
          mode: 'observe',
          decision: 'would_apply',
          reason: 'observe_would_apply',
        }),
      ).toBe(observeMetricBefore + 2)

      // wouldDeny 谓词：observe 下记录 would_deny，值仍是 baseline
      await setValue('auth.risk.thresholds', {
        ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS,
        failedLoginThreshold: 3,
      })
      await setMode('auth.risk.thresholds', 'observe')
      const denyBefore = await metricValue({
        policy_key: 'auth.risk.thresholds',
        decision: 'would_deny',
        reason: 'observe_would_deny',
      })
      const denied = await runtime.resolveRuntimePolicy('auth.risk.thresholds', {
        baseline: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS },
        wouldDeny: (candidate, base) =>
          (candidate.failedLoginThreshold ?? 99) < base.failedLoginThreshold,
      })
      expect(denied).toMatchObject({
        value: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS },
        decision: 'would_deny',
        reason: 'observe_would_deny',
        changed: true,
      })
      expect(
        await metricValue({
          policy_key: 'auth.risk.thresholds',
          decision: 'would_deny',
          reason: 'observe_would_deny',
        }),
      ).toBe(denyBefore + 1)

      // 过期 observe：回落 enforce 并应用候选值
      await expireMode('auth.cleanup.retention')
      app.get(PolicyCenterRuntimeCache).clear()
      const expired = await runtime.resolveRuntimePolicy<Record<string, unknown>>(
        'auth.cleanup.retention',
        { baseline },
      )
      expect(expired).toMatchObject({
        value: candidate,
        candidate,
        mode: 'enforce',
        configuredMode: 'observe',
        expired: true,
        decision: 'applied',
        reason: 'enforce_after_expired_observe',
        changed: true,
      })

      // 非法存储值（schema 不匹配）：fallback invalid_fallback + 默认配置
      await corruptValue('auth.cleanup.retention')
      app.get(PolicyCenterRuntimeCache).clear()
      const cleanupInvalid = await resolveAuthCleanupConfigWithPolicy(runtime)
      expect(cleanupInvalid.decision).toMatchObject({
        decision: 'fallback',
        reason: 'invalid_fallback',
        value: baseline,
        candidate: null,
      })
      expect(cleanupInvalid.config).toEqual(baseline)

      // 读取失败：fallback read_failed_fallback + warn 日志
      const getEffectiveSpy = vi
        .spyOn(policyCenter, 'getEffective')
        .mockRejectedValueOnce(new Error('policy storage unavailable'))
      try {
        app.get(PolicyCenterRuntimeCache).clear()
        const failed = await runtime.resolveRuntimePolicy('auth.session.runtime', {
          baseline: { reuseGraceSeconds: 10, deviceTrustDays: 30 },
        })
        expect(failed).toMatchObject({
          value: { reuseGraceSeconds: 10, deviceTrustDays: 30 },
          candidate: null,
          readFailed: true,
          decision: 'fallback',
          reason: 'read_failed_fallback',
          changed: false,
        })
        expect(runtimeLogLines(warnSpy).some((line) => line.includes('decision=fallback'))).toBe(
          true,
        )
      } finally {
        getEffectiveSpy.mockRestore()
      }
    } finally {
      logSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('运行期缓存：值更新 / rollback / mode 变更立即失效，无需等待 2s TTL', async () => {
    const baseline = { ...WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS }
    await setValue('auth.cleanup.retention', baseline)
    expect(
      (await runtime.resolveRuntimePolicy('auth.cleanup.retention', { baseline })).value,
    ).toEqual(baseline)

    const updatedValue = {
      rtRetentionDays: 9,
      logRetentionDays: 200,
      orphanMinAgeMs: 3_600_000,
      dryRun: false,
    }
    const updateResult = await policyCenter.updateFamilyValueSystem({
      key: 'auth.cleanup.retention',
      value: updatedValue,
      reason: 'cache invalidation value update',
    })
    const afterUpdate = await runtime.resolveRuntimePolicy('auth.cleanup.retention', { baseline })
    expect(afterUpdate).toMatchObject({
      value: updatedValue,
      version: 2,
      mode: 'enforce',
      decision: 'applied',
      reason: 'enforce_applied',
    })

    const rollbackResult = await policyCenter.rollback({
      revisionId: updateResult.revision.id,
      target: 'before',
      expectedVersion: 2,
      reason: 'cache invalidation rollback',
      actor: ACTOR,
    })
    expect(rollbackResult.revision.version).toBe(3)
    const afterRollback = await runtime.resolveRuntimePolicy('auth.cleanup.retention', {
      baseline,
    })
    expect(afterRollback).toMatchObject({
      value: baseline,
      version: 3,
      decision: 'applied',
    })

    await setMode('auth.cleanup.retention', 'observe')
    const afterMode = await runtime.resolveRuntimePolicy('auth.cleanup.retention', { baseline })
    expect(afterMode).toMatchObject({
      value: baseline,
      candidate: baseline,
      mode: 'observe',
      decision: 'would_apply',
      version: 3,
    })
  })

  it('cleanup 配置边界纯函数 + enforce 极值真实清理 / dryRun / observe 基线 / 损坏与读取失败回落', async () => {
    expect(resolveAuthCleanupConfig()).toEqual(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS)
    expect(resolveAuthCleanupConfig(null)).toEqual(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS)
    expect(
      resolveAuthCleanupConfig({
        rtRetentionDays: 1,
        logRetentionDays: 30,
        orphanMinAgeMs: 60_000,
        dryRun: true,
      }),
    ).toEqual({
      rtRetentionDays: 1,
      logRetentionDays: 30,
      orphanMinAgeMs: 60_000,
      dryRun: true,
    })
    expect(
      resolveAuthCleanupConfig({
        rtRetentionDays: 3650,
        logRetentionDays: 3650,
        orphanMinAgeMs: 604_800_000,
        dryRun: false,
      }),
    ).toEqual({
      rtRetentionDays: 3650,
      logRetentionDays: 3650,
      orphanMinAgeMs: 604_800_000,
      dryRun: false,
    })
    for (const bad of [-1, 0, 3651, 1.5, Number.NaN, '7' as unknown as number]) {
      expect(resolveAuthCleanupConfig({ rtRetentionDays: bad }).rtRetentionDays).toBe(7)
    }
    for (const bad of [-5, 29, 3651, 30.5, '180' as unknown as number]) {
      expect(resolveAuthCleanupConfig({ logRetentionDays: bad }).logRetentionDays).toBe(180)
    }
    for (const bad of [-1, 0, 59_999, 604_800_001, 1.1, '60000' as unknown as number]) {
      expect(resolveAuthCleanupConfig({ orphanMinAgeMs: bad }).orphanMinAgeMs).toBe(3_600_000)
    }
    expect(resolveAuthCleanupConfig({ dryRun: 'true' as unknown as boolean }).dryRun).toBe(false)
    expect(resolveAuthCleanupConfig({ unknown: 1 } as never)).toEqual(
      WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
    )

    // 无策略行：default 决策 + 默认配置
    const noPolicy = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(noPolicy.decision).toMatchObject({ decision: 'default', reason: 'no_candidate_default' })
    expect(noPolicy.config).toEqual(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS)

    // enforce 最小边界：1 天 / 30 天 / 60s / 非 dry-run
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 1,
      logRetentionDays: 30,
      orphanMinAgeMs: 60_000,
      dryRun: false,
    })
    const minResolved = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(minResolved.decision).toMatchObject({ decision: 'applied', reason: 'enforce_applied' })
    expect(minResolved.config).toEqual({
      rtRetentionDays: 1,
      logRetentionDays: 30,
      orphanMinAgeMs: 60_000,
      dryRun: false,
    })

    const rtOld = `rt-min-old-${seed}-${randomUUID()}`
    const rtRecent = `rt-min-recent-${seed}-${randomUUID()}`
    await insertRt(rtOld, 2)
    await insertRt(rtRecent, 0.95)
    expect(await purgeService.purgeExpiredRefreshTokens()).toBeGreaterThanOrEqual(1)
    expect(await rtExists(rtOld)).toBe(false)
    expect(await rtExists(rtRecent)).toBe(true)

    await insertAuthLog(31)
    await insertAuthLog(29)
    expect(await logPurgeService.purgeAuthLogs()).toBeGreaterThanOrEqual(1)
    expect(await countAuthLogs()).toBe(1)

    const oldSid = randomUUID().replaceAll('-', '')
    const recentSid = randomUUID().replaceAll('-', '')
    await putSession(oldSid, Date.now() - 120_000)
    await putSession(recentSid, Date.now() - 30_000)
    expect(await orphanService.purgeOrphanAuthSessions()).toBeGreaterThanOrEqual(1)
    expect(await sessionExists(oldSid)).toBe(false)
    expect(await sessionExists(recentSid)).toBe(true)

    // enforce 最大边界 + dry-run：RT 忽略 dryRun；日志/孤儿只报数不删
    await adminPg.query('DELETE FROM sys_log_auth WHERE user_name = $1', [logUser])
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 3650,
      logRetentionDays: 3650,
      orphanMinAgeMs: 604_800_000,
      dryRun: true,
    })
    expect((await resolveAuthCleanupConfigWithPolicy(runtime)).config).toMatchObject({
      rtRetentionDays: 3650,
      logRetentionDays: 3650,
      orphanMinAgeMs: 604_800_000,
      dryRun: true,
    })
    const rtTooOld = `rt-max-old-${seed}-${randomUUID()}`
    const rtInside = `rt-max-inside-${seed}-${randomUUID()}`
    await insertRt(rtTooOld, 3651)
    await insertRt(rtInside, 3649)
    expect(await purgeService.purgeExpiredRefreshTokens()).toBeGreaterThanOrEqual(1)
    expect(await rtExists(rtTooOld)).toBe(false)
    expect(await rtExists(rtInside)).toBe(true)

    await insertAuthLog(3651)
    await insertAuthLog(3649)
    expect(await logPurgeService.purgeAuthLogs()).toBeGreaterThanOrEqual(1)
    expect(await countAuthLogs()).toBe(2)
    const oldMaxSid = randomUUID().replaceAll('-', '')
    const recentMaxSid = randomUUID().replaceAll('-', '')
    await putSession(oldMaxSid, Date.now() - 8 * 86_400_000)
    await putSession(recentMaxSid, Date.now() - 6 * 86_400_000)
    expect(await orphanService.purgeOrphanAuthSessions()).toBeGreaterThanOrEqual(1)
    expect(await sessionExists(oldMaxSid)).toBe(true)
    expect(await sessionExists(recentMaxSid)).toBe(true)

    // dryRun=false：日志/孤儿真实清理（边界外删、边界内留）
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 3650,
      logRetentionDays: 3650,
      orphanMinAgeMs: 604_800_000,
      dryRun: false,
    })
    expect(await logPurgeService.purgeAuthLogs()).toBeGreaterThanOrEqual(1)
    expect(await countAuthLogs()).toBe(1)
    expect(await orphanService.purgeOrphanAuthSessions()).toBeGreaterThanOrEqual(1)
    expect(await sessionExists(oldMaxSid)).toBe(false)
    expect(await sessionExists(recentMaxSid)).toBe(true)

    // observe：候选不生效，真实清理仍用默认基线（7d / 180d / 1h / 非 dry-run）
    await adminPg.query('DELETE FROM sys_log_auth WHERE user_name = $1', [logUser])
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 1,
      logRetentionDays: 30,
      orphanMinAgeMs: 60_000,
      dryRun: true,
    })
    await setMode('auth.cleanup.retention', 'observe')
    const observed = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(observed.decision).toMatchObject({
      mode: 'observe',
      decision: 'would_apply',
      reason: 'observe_would_apply',
    })
    expect(observed.config).toEqual(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS)

    const rt2d = `rt-obs-2d-${seed}-${randomUUID()}`
    const rt8d = `rt-obs-8d-${seed}-${randomUUID()}`
    await insertRt(rt2d, 2)
    await insertRt(rt8d, 8)
    await insertAuthLog(100)
    await insertAuthLog(200)
    const obsShortSid = randomUUID().replaceAll('-', '')
    const obsLongSid = randomUUID().replaceAll('-', '')
    await putSession(obsShortSid, Date.now() - 40 * 60_000)
    await putSession(obsLongSid, Date.now() - 65 * 60_000)
    await purgeService.purgeExpiredRefreshTokens()
    expect(await rtExists(rt2d)).toBe(true)
    expect(await rtExists(rt8d)).toBe(false)
    await logPurgeService.purgeAuthLogs()
    expect(await countAuthLogs()).toBe(1)
    await orphanService.purgeOrphanAuthSessions()
    expect(await sessionExists(obsShortSid)).toBe(true)
    expect(await sessionExists(obsLongSid)).toBe(false)

    // 值更新与 mode 切换立即失效运行期缓存（不手工 clear）
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 2,
      logRetentionDays: 60,
      orphanMinAgeMs: 120_000,
      dryRun: false,
    })
    const afterValue = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(afterValue.decision).toMatchObject({
      version: 5,
      mode: 'observe',
      decision: 'would_apply',
    })
    expect(afterValue.decision.candidate).toEqual({
      rtRetentionDays: 2,
      logRetentionDays: 60,
      orphanMinAgeMs: 120_000,
      dryRun: false,
    })
    await setMode('auth.cleanup.retention', 'enforce')
    const afterEnforce = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(afterEnforce.decision).toMatchObject({
      version: 5,
      mode: 'enforce',
      decision: 'applied',
      reason: 'enforce_applied',
    })
    expect(afterEnforce.config).toEqual({
      rtRetentionDays: 2,
      logRetentionDays: 60,
      orphanMinAgeMs: 120_000,
      dryRun: false,
    })

    // 损坏值 / 读取失败：fail-closed 默认配置
    await corruptValue('auth.cleanup.retention')
    app.get(PolicyCenterRuntimeCache).clear()
    const invalid = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(invalid.decision).toMatchObject({ decision: 'fallback', reason: 'invalid_fallback' })
    expect(invalid.config).toEqual(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS)

    const spy = vi
      .spyOn(policyCenter, 'getEffective')
      .mockRejectedValueOnce(new Error('cleanup read failed'))
    try {
      app.get(PolicyCenterRuntimeCache).clear()
      const failed = await resolveAuthCleanupConfigWithPolicy(runtime)
      expect(failed.decision).toMatchObject({
        decision: 'fallback',
        reason: 'read_failed_fallback',
      })
      expect(failed.config).toEqual(WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS)
    } finally {
      spy.mockRestore()
    }
  })

  it('风险 / 观察阈值纯函数边界、evaluateObservationWindow 精确边界与 SecurityRiskConfigService / ObservationService 消费', async () => {
    const minRisk = {
      failedLoginThreshold: 1,
      rateLimitIp1m: 1,
      rateLimitIp5m: 1,
      rateLimitDevice1m: 1,
      rateLimitUser1m: 1,
      riskLevelHigh: 0,
      riskLevelCritical: 0,
      deviceNewDays: 0,
      deviceRecentDays: 0,
      userDeviceInactiveDays: 1,
    }
    const maxRisk = {
      failedLoginThreshold: 100,
      rateLimitIp1m: 100_000,
      rateLimitIp5m: 1_000_000,
      rateLimitDevice1m: 100_000,
      rateLimitUser1m: 100_000,
      riskLevelHigh: 1,
      riskLevelCritical: 1,
      deviceNewDays: 365,
      deviceRecentDays: 365,
      userDeviceInactiveDays: 3650,
    }
    const baselineRisk = { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS }
    expect(normalizeRiskThresholdPolicyValue(undefined)).toEqual(baselineRisk)
    expect(normalizeRiskThresholdPolicyValue(null)).toEqual(baselineRisk)
    expect(normalizeRiskThresholdPolicyValue(minRisk)).toEqual(minRisk)
    expect(normalizeRiskThresholdPolicyValue(maxRisk)).toEqual(maxRisk)
    expect(
      normalizeRiskThresholdPolicyValue({
        ...baselineRisk,
        failedLoginThreshold: 0,
        rateLimitIp1m: 100_001,
        rateLimitIp5m: 1.5,
        rateLimitDevice1m: '100' as unknown as number,
        riskLevelHigh: -0.1,
        riskLevelCritical: 1.1,
        deviceNewDays: 366,
        deviceRecentDays: Number.NaN,
        userDeviceInactiveDays: 3651,
      }),
    ).toEqual(baselineRisk)
    expect(
      normalizeRiskThresholdPolicyValue({
        ...baselineRisk,
        failedLoginThreshold: 2,
        rateLimitIp1m: 'bad' as unknown as number,
        deviceNewDays: 3,
      }),
    ).toEqual({ ...baselineRisk, failedLoginThreshold: 2, deviceNewDays: 3 })
    expect(
      normalizeRiskThresholdPolicyValue({
        ...baselineRisk,
        riskLevelHigh: 0.9,
        riskLevelCritical: 0.5,
      }),
    ).toEqual(baselineRisk)
    expect(
      normalizeRiskThresholdPolicyValue({
        ...baselineRisk,
        riskLevelHigh: 0.5,
        riskLevelCritical: 0.5,
      }),
    ).toMatchObject({ riskLevelHigh: 0.5, riskLevelCritical: 0.5 })
    expect(
      normalizeRiskThresholdPolicyValue({ ...baselineRisk, unknownField: 1 } as never),
    ).toEqual(baselineRisk)

    expect(isRiskThresholdPolicyValueStricter(baselineRisk, baselineRisk)).toBe(false)
    for (const patch of [
      { failedLoginThreshold: 4 },
      { rateLimitIp1m: 100 },
      { rateLimitIp5m: 300 },
      { rateLimitDevice1m: 100 },
      { rateLimitUser1m: 100 },
      { riskLevelHigh: 0.5 },
      { riskLevelCritical: 0.7 },
      { deviceNewDays: 2 },
      { deviceRecentDays: 8 },
      { userDeviceInactiveDays: 29 },
    ]) {
      expect(
        isRiskThresholdPolicyValueStricter({ ...baselineRisk, ...patch }, baselineRisk),
        JSON.stringify(patch),
      ).toBe(true)
    }
    for (const patch of [
      { failedLoginThreshold: 6 },
      { rateLimitIp1m: 130 },
      { rateLimitIp5m: 410 },
      { rateLimitDevice1m: 130 },
      { rateLimitUser1m: 130 },
      { riskLevelHigh: 0.7 },
      { riskLevelCritical: 0.9 },
      { deviceNewDays: 0 },
      { deviceRecentDays: 6 },
      { userDeviceInactiveDays: 31 },
    ]) {
      expect(
        isRiskThresholdPolicyValueStricter({ ...baselineRisk, ...patch }, baselineRisk),
        JSON.stringify(patch),
      ).toBe(false)
    }

    const thresholds = {
      windowDays: 30,
      expiryWarningDays: 7,
      minSamples: 0,
      allowDenyRate: 0,
    }
    const exactExpiry = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:00:00.000Z',
        now: '2026-12-01T00:00:00.000Z',
        samples: 0,
        denyRate: 0,
      },
      thresholds,
    )
    expect(exactExpiry).toMatchObject({
      windowElapsed: true,
      expired: true,
      expiresSoon: false,
      samples: 0,
      denyRate: 0,
      promotionEligible: true,
      reasons: ['eligible'],
    })
    const beforeBoundary = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:00:00.000Z',
        now: '2026-12-01T00:00:00.000Z',
        samples: 0,
        denyRate: 1,
      },
      { ...thresholds, allowDenyRate: 1 },
    )
    expect(beforeBoundary.promotionEligible).toBe(true)
    const denyExceeded = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        now: '2026-12-01T00:00:00.000Z',
        samples: 1,
        denyRate: 0.0500001,
      },
      { ...thresholds, minSamples: 1, allowDenyRate: 0.05 },
    )
    expect(denyExceeded).toMatchObject({
      windowElapsed: true,
      promotionEligible: false,
      reasons: ['deny_rate_exceeded'],
    })
    const denyBoundary = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        now: '2026-12-01T00:00:00.000Z',
        samples: 1,
        denyRate: 0.05,
      },
      { ...thresholds, minSamples: 1, allowDenyRate: 0.05 },
    )
    expect(denyBoundary.promotionEligible).toBe(true)

    const warningExact = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:00:00.000Z',
        now: '2026-11-24T00:00:00.000Z',
        samples: 0,
        denyRate: 0,
      },
      { ...thresholds, minSamples: 100 },
    )
    expect(warningExact).toMatchObject({
      windowElapsed: false,
      expired: false,
      expiresSoon: true,
      promotionEligible: false,
      reasons: expect.arrayContaining(['window_not_elapsed', 'insufficient_samples']),
    })
    const warningJustOutside = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        expiresAt: '2026-12-01T00:00:00.000Z',
        now: '2026-11-23T23:59:59.999Z',
        samples: 100,
        denyRate: 0,
      },
      thresholds,
    )
    expect(warningJustOutside.expiresSoon).toBe(false)
    const derivedExpiry = evaluateObservationWindow(
      {
        startedAt: '2026-11-01T00:00:00.000Z',
        now: '2026-12-01T00:00:00.000Z',
        samples: 100,
        denyRate: 0,
      },
      { ...thresholds, minSamples: 100 },
    )
    expect(derivedExpiry).toMatchObject({
      effectiveExpiresAt: '2026-12-01T00:00:00.000Z',
      windowElapsed: true,
      expired: true,
      promotionEligible: true,
    })

    for (const invalid of [
      { startedAt: 'bad-date', samples: 1, denyRate: 0 },
      { startedAt: '2026-11-01T00:00:00.000Z', samples: -1, denyRate: 0 },
      { startedAt: '2026-11-01T00:00:00.000Z', samples: 1, denyRate: 1.01 },
      { startedAt: '2026-11-01T00:00:00.000Z', samples: 1, denyRate: -0.01 },
      { startedAt: '2026-11-01T00:00:00.000Z', samples: 1, denyRate: Number.NaN },
    ]) {
      const result = evaluateObservationWindow(invalid, thresholds)
      expect(result).toMatchObject({
        promotionEligible: false,
        reasons: ['invalid_input'],
        samples: invalid.samples < 0 ? 0 : invalid.samples,
        denyRate: invalid.denyRate >= 0 && invalid.denyRate <= 1 ? invalid.denyRate : 0,
      })
    }

    // 真实应用：SecurityRiskConfigService
    const initialRisk = await riskConfig.resolveThresholds()
    expect(initialRisk).toMatchObject({
      decision: { decision: 'default', reason: 'no_candidate_default' },
      value: baselineRisk,
      thresholds: {
        failedLogin: { threshold: 5 },
        rate: { ip1m: 120, ip5m: 400, device1m: 120, user1m: 120 },
        device: { newDeviceDays: 1, recentDeviceDays: 7 },
        userDevice: { inactiveDays: 30 },
      },
      riskLevel: { critical: 0.8, high: 0.6, medium: 0.3, low: 0 },
    })

    await setValue('auth.risk.thresholds', maxRisk)
    expect(await riskConfig.resolveThresholds()).toMatchObject({
      decision: { decision: 'applied', reason: 'enforce_applied' },
      value: maxRisk,
      thresholds: {
        failedLogin: { threshold: 100 },
        rate: { ip1m: 100_000, ip5m: 1_000_000, device1m: 100_000, user1m: 100_000 },
        device: { newDeviceDays: 365, recentDeviceDays: 365 },
        userDevice: { inactiveDays: 3650 },
      },
      riskLevel: { critical: 1, high: 1 },
    })

    // 倒挂阈值：服务端归一回落默认 high/critical，其余字段保留
    await setValue('auth.risk.thresholds', {
      ...baselineRisk,
      riskLevelHigh: 0.9,
      riskLevelCritical: 0.5,
    })
    const inverted = await riskConfig.resolveThresholds()
    expect(inverted.decision.decision).toBe('applied')
    expect(inverted.value).toEqual(baselineRisk)
    expect(inverted.riskLevel).toMatchObject({ high: 0.6, critical: 0.8 })

    // observe：收紧 → would_deny 且阈值不变；放宽 → would_apply 且阈值不变
    await setValue('auth.risk.thresholds', {
      ...baselineRisk,
      failedLoginThreshold: 2,
      riskLevelHigh: 0.4,
    })
    await setMode('auth.risk.thresholds', 'observe')
    expect(await riskConfig.resolveThresholds()).toMatchObject({
      decision: {
        mode: 'observe',
        decision: 'would_deny',
        reason: 'observe_would_deny',
        candidate: { ...baselineRisk, failedLoginThreshold: 2, riskLevelHigh: 0.4 },
      },
      value: baselineRisk,
      thresholds: { failedLogin: { threshold: 5 } },
      riskLevel: { high: 0.6, critical: 0.8 },
    })
    await setValue('auth.risk.thresholds', {
      ...baselineRisk,
      failedLoginThreshold: 50,
      rateLimitIp1m: 900,
      rateLimitIp5m: 2_000,
      rateLimitDevice1m: 900,
      rateLimitUser1m: 900,
      riskLevelHigh: 0.7,
      riskLevelCritical: 0.9,
      deviceNewDays: 0,
      deviceRecentDays: 6,
      userDeviceInactiveDays: 90,
    })
    expect(await riskConfig.resolveThresholds()).toMatchObject({
      decision: {
        mode: 'observe',
        decision: 'would_apply',
        reason: 'observe_would_apply',
      },
      value: baselineRisk,
      thresholds: { failedLogin: { threshold: 5 } },
    })

    // 非法 / 读取失败：fallback 默认
    await setMode('auth.risk.thresholds', 'enforce')
    await corruptValue('auth.risk.thresholds')
    app.get(PolicyCenterRuntimeCache).clear()
    expect(await riskConfig.resolveThresholds()).toMatchObject({
      decision: { decision: 'fallback', reason: 'invalid_fallback' },
      value: baselineRisk,
      thresholds: { failedLogin: { threshold: 5 } },
    })
    const riskReadSpy = vi
      .spyOn(policyCenter, 'getEffective')
      .mockRejectedValueOnce(new Error('risk read failed'))
    try {
      app.get(PolicyCenterRuntimeCache).clear()
      expect(await riskConfig.resolveThresholds()).toMatchObject({
        decision: { decision: 'fallback', reason: 'read_failed_fallback' },
        value: baselineRisk,
      })
    } finally {
      riskReadSpy.mockRestore()
    }

    // 真实应用：PolicyCenterObservationService（默认 / enforce 边界 / observe / fallback）
    expect(await observation.resolveThresholds()).toMatchObject({
      decision: { decision: 'default', reason: 'no_candidate_default' },
      thresholds: { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
    })
    await setValue('auth.observation.thresholds', {
      windowDays: 1,
      expiryWarningDays: 1,
      minSamples: 0,
      allowDenyRate: 1,
    })
    const enforcedObservation = await observation.resolveThresholds()
    expect(enforcedObservation).toMatchObject({
      decision: { decision: 'applied', reason: 'enforce_applied' },
      thresholds: { windowDays: 1, expiryWarningDays: 1, minSamples: 0, allowDenyRate: 1 },
    })
    const evaluated = await observation.evaluate({
      startedAt: '2026-12-15T00:00:00.000Z',
      now: '2026-12-16T00:00:00.000Z',
      samples: 0,
      denyRate: 1,
    })
    expect(evaluated.expected.promotionEligible).toBe(true)

    await setValue('auth.observation.thresholds', {
      windowDays: 60,
      expiryWarningDays: 7,
      minSamples: 200,
      allowDenyRate: 0,
    })
    await setMode('auth.observation.thresholds', 'observe')
    const observedTight = await observation.resolveThresholds()
    expect(observedTight).toMatchObject({
      decision: {
        mode: 'observe',
        decision: 'would_deny',
        reason: 'observe_would_deny',
      },
      thresholds: { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
    })
    await setValue('auth.observation.thresholds', {
      windowDays: 7,
      expiryWarningDays: 1,
      minSamples: 1,
      allowDenyRate: 0.5,
    })
    expect(await observation.resolveThresholds()).toMatchObject({
      decision: { mode: 'observe', decision: 'would_apply' },
      thresholds: { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
    })
    await setMode('auth.observation.thresholds', 'enforce')
    await corruptValue('auth.observation.thresholds')
    app.get(PolicyCenterRuntimeCache).clear()
    expect(await observation.resolveThresholds()).toMatchObject({
      decision: { decision: 'fallback', reason: 'invalid_fallback' },
      thresholds: { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
    })
  })

  it('会话运行时边界 + 设备信任真实写入 + 损坏值/过期 observe 回落', async () => {
    expect(await resolveGrace()).toBe(10)
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(30)

    const base = new Date('2026-01-01T00:00:00.000Z')
    await setValue('auth.session.runtime', { reuseGraceSeconds: 0, deviceTrustDays: 1 })
    expect(await resolveGrace()).toBe(0)
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(1)
    expect(daysFromBase(base, await deviceRepo.resolveTrustedExpiredAt(base))).toBe(1)

    await setValue('auth.session.runtime', { reuseGraceSeconds: 300, deviceTrustDays: 365 })
    expect(await resolveGrace()).toBe(300)
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(365)
    expect(daysFromBase(base, await deviceRepo.resolveTrustedExpiredAt(base))).toBe(365)

    // 真实设备信任消费面：updateTrustedStatusForUserDevice 写 trusted_expired_at
    const enforcedResult = await deviceShared.updateTrustedStatusForUserDevice(
      userId,
      deviceId,
      true,
    )
    expect(enforcedResult).toBe(true)
    const enforcedRows: Array<{ trusted: boolean; trusted_expired_at: Date }> = await adminPg.query(
      'SELECT trusted, trusted_expired_at FROM sys_user_device WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
    expect(enforcedRows[0]?.trusted).toBe(true)
    expect(daysFromBase(new Date(), enforcedRows[0]!.trusted_expired_at)).toBeGreaterThan(364.9)
    expect(daysFromBase(new Date(), enforcedRows[0]!.trusted_expired_at)).toBeLessThan(365.1)

    // observe 候选不生效：deviceTrustDays 候选 5 仍写默认 30 天
    await setValue('auth.session.runtime', { reuseGraceSeconds: 5, deviceTrustDays: 5 })
    await setMode('auth.session.runtime', 'observe')
    expect(await resolveGrace()).toBe(10)
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(30)
    await deviceShared.updateTrustedStatusForUserDevice(userId, deviceId, true)
    const observedRows: Array<{ trusted_expired_at: Date }> = await adminPg.query(
      'SELECT trusted_expired_at FROM sys_user_device WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
    expect(daysFromBase(new Date(), observedRows[0]!.trusted_expired_at)).toBeGreaterThan(29.9)
    expect(daysFromBase(new Date(), observedRows[0]!.trusted_expired_at)).toBeLessThan(30.1)

    // 过期 observe 回落 enforce：应用候选 5 天 / 5 秒
    await expireMode('auth.session.runtime')
    app.get(PolicyCenterRuntimeCache).clear()
    expect(await resolveGrace()).toBe(5)
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(5)
    await deviceShared.updateTrustedStatusForUserDevice(userId, deviceId, true)
    const expiredRows: Array<{ trusted_expired_at: Date }> = await adminPg.query(
      'SELECT trusted_expired_at FROM sys_user_device WHERE user_id = $1 AND device_id = $2',
      [userId, deviceId],
    )
    expect(daysFromBase(new Date(), expiredRows[0]!.trusted_expired_at)).toBeGreaterThan(4.9)
    expect(daysFromBase(new Date(), expiredRows[0]!.trusted_expired_at)).toBeLessThan(5.1)

    // 取消信任清空 expiresAt
    await deviceShared.updateTrustedStatusForUserDevice(userId, deviceId, false)
    const untrustedRows: Array<{ trusted: boolean; trusted_expired_at: Date | null }> =
      await adminPg.query(
        'SELECT trusted, trusted_expired_at FROM sys_user_device WHERE user_id = $1 AND device_id = $2',
        [userId, deviceId],
      )
    expect(untrustedRows[0]).toEqual({ trusted: false, trusted_expired_at: null })

    // 损坏存储值：默认 10s / 30 天
    await corruptValue('auth.session.runtime')
    app.get(PolicyCenterRuntimeCache).clear()
    expect(await resolveGrace()).toBe(10)
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(30)
  })

  it('事件总线 / socket reconcile 调参边界、env 退休 / 实例身份派生 / 启动摘要', async () => {
    expect(normalizePublishTimeoutMs(1)).toBe(1)
    expect(normalizePublishTimeoutMs(60_000)).toBe(60_000)
    for (const bad of [0, -1, 60_001, 1.5, Number.NaN, '500' as unknown as number]) {
      expect(normalizePublishTimeoutMs(bad)).toBe(AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs)
    }
    expect(normalizeSocketReconcileIntervalMs(5_000)).toBe(5_000)
    expect(normalizeSocketReconcileIntervalMs(3_600_000)).toBe(3_600_000)
    for (const bad of [4_999, 0, 3_600_001, 1.5, '60000' as unknown as number]) {
      expect(normalizeSocketReconcileIntervalMs(bad)).toBe(
        AUTH_EVENT_BUS_DEFAULTS.socketReconcileIntervalMs,
      )
    }

    expect(resolveAuthEventBusChannel({})).toBe('WALNUT_CACHE_AUTH_EVENTS_V1')
    expect(resolveAuthEventBusChannel({ APP_CACHE_PREFIX: '   ' })).toBe(
      'WALNUT_CACHE_AUTH_EVENTS_V1',
    )
    expect(
      resolveAuthEventBusChannel({
        APP_CACHE_PREFIX: '  CUSTOM_PREFIX  ',
        AUTH_EVENT_BUS_CHANNEL: 'ignored',
      }),
    ).toBe('CUSTOM_PREFIX_AUTH_EVENTS_V1')
    expect(resolveInstanceId({ HOSTNAME: '  node-1  ' }, 'fallback')).toBe('node-1')
    expect(resolveInstanceId({ INSTANCE_ID: 'retired' }, 'fallback-host')).toBe('fallback-host')
    expect(resolveInstanceId({}, 'os-host')).toBe('os-host')
    expect(resolveInstanceId({}, '')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    )
    expect(resolveInstanceRole(['node', 'dist/apps/worker/src/main.js'])).toBe('worker')
    expect(resolveInstanceRole(['node', 'C:\\app\\apps\\worker\\main.js'])).toBe('worker')
    expect(resolveInstanceRole(['node', 'dist/worker.module.js'])).toBe('worker')
    expect(resolveInstanceRole(['node', 'dist/apps/cli/src/auth.js'])).toBe('cli')
    expect(resolveInstanceRole(['node', 'dist/apps/api/src/main.js'])).toBe('api')
    expect(resolveInstanceRole([])).toBe('api')

    const retiredEnv: Record<string, string> = {
      AUTH_RT_RETENTION_DAYS: '1',
      AUTH_LOG_RETENTION_DAYS: '30',
      AUTH_CLEANUP_DRY_RUN: 'true',
      AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS: '1',
      AUTH_SOCKET_RECONCILE_INTERVAL_MS: '5000',
      AUTH_EVENT_BUS_CHANNEL: 'retired-channel',
      INSTANCE_ID: 'retired-instance',
      APP_INSTANCE_ROLE: 'worker',
    }
    const resolvedConfig = resolveAuthEventBusConfig(
      {
        ...retiredEnv,
        AUTH_EVENT_BUS_ENABLED: 'false',
        APP_CACHE_PREFIX: 'PFX',
        HOSTNAME: 'host-x',
      },
      { argv: ['node', 'dist/apps/api/src/main.js'] },
    )
    expect(resolvedConfig).toMatchObject({
      enabled: false,
      channel: 'PFX_AUTH_EVENTS_V1',
      publishTimeoutMs: AUTH_EVENT_BUS_DEFAULTS.publishTimeoutMs,
      instanceId: 'host-x',
      role: 'api',
    })
    expect(
      resolveAuthEventBusConfig(
        { AUTH_EVENT_BUS_ENABLED: '0', APP_CACHE_PREFIX: 'PFX', HOSTNAME: 'host-x' },
        { argv: ['node', 'dist/apps/worker/src/main.js'] },
      ),
    ).toMatchObject({ enabled: false, role: 'worker' })
    expect(resolveAuthEventBusConfig({ AUTH_EVENT_BUS_ENABLED: 'not-bool' }).enabled).toBe(true)

    const retiredNames = [...Object.keys(retiredEnv), 'AUTH_DEVICE_TRUST_DAYS']
    for (const name of retiredNames) {
      expect(RETIRED_ENV_NAMES.has(name), name).toBe(true)
      expect(ENV_ENTRY_BY_NAME.has(name), name).toBe(false)
    }
    const retiredEntries = new Map(RETIRED_ENV_REGISTRY.map((entry) => [entry.name, entry]))
    for (const name of Object.keys(retiredEnv)) {
      expect(retiredEntries.get(name), name).toMatchObject({
        name,
        replacement: expect.any(String),
        removedAt: '2026-12-16',
      })
      expect(retiredEntries.get(name)?.replacement.length, name).toBeGreaterThan(0)
    }

    const identity = resolveAuthEventBusConfig(
      { APP_CACHE_PREFIX: 'PFX', HOSTNAME: 'host-x' },
      { argv: ['node', 'dist/apps/api/src/main.js'] },
    )
    const summary = formatAuthRuntimeSummary(buildAuthConfig({}), {
      nodeEnv: 'production',
      instanceIdentity: {
        instanceId: identity.instanceId,
        role: identity.role,
        eventBusChannel: identity.channel,
      },
    })
    expect(summary).toContain('admissionMode=observe(source=default)')
    expect(summary).toContain(
      'instanceId=host-x instanceRole=api eventBusChannel=PFX_AUTH_EVENTS_V1',
    )
    expect(summary).not.toContain('AUTH_ADMISSION_MODE')

    // 真实 AuthEventBusService / SocketReconcileService 消费边界
    const reconcile = socketReconcile as unknown as { resolveIntervalMs: () => Promise<number> }
    const resolveReconcileInterval = async () => reconcile.resolveIntervalMs()

    await eventBus.stop()
    await setValue('auth.event-bus.tunables', {
      publishTimeoutMs: 1,
      socketReconcileIntervalMs: 5_000,
    })
    await eventBus.start()
    expect(eventBus.getConfig().publishTimeoutMs).toBe(1)
    expect(eventBus.getSocketReconcileIntervalMs()).toBe(5_000)
    expect(await resolveReconcileInterval()).toBe(5_000)
    await eventBus.stop()

    await setValue('auth.event-bus.tunables', {
      publishTimeoutMs: 60_000,
      socketReconcileIntervalMs: 3_600_000,
    })
    await eventBus.start()
    expect(eventBus.getConfig().publishTimeoutMs).toBe(60_000)
    expect(eventBus.getSocketReconcileIntervalMs()).toBe(3_600_000)
    expect(await resolveReconcileInterval()).toBe(3_600_000)
    await eventBus.stop()

    await setMode('auth.event-bus.tunables', 'observe')
    await setValue('auth.event-bus.tunables', {
      publishTimeoutMs: 120,
      socketReconcileIntervalMs: 6_000,
    })
    await eventBus.start()
    expect(eventBus.getConfig().publishTimeoutMs).toBe(500)
    expect(eventBus.getSocketReconcileIntervalMs()).toBe(60_000)
    expect(await resolveReconcileInterval()).toBe(60_000)
    await eventBus.stop()

    await setMode('auth.event-bus.tunables', 'enforce')
    await corruptValue('auth.event-bus.tunables')
    app.get(PolicyCenterRuntimeCache).clear()
    await eventBus.start()
    expect(eventBus.getConfig().publishTimeoutMs).toBe(500)
    expect(eventBus.getSocketReconcileIntervalMs()).toBe(60_000)
    expect(await resolveReconcileInterval()).toBe(60_000)
    await eventBus.stop()
  })

  it('legacy app_setting 读回落移除：投影只用 Policy Center / 通用与迁移写通道边界', async () => {
    const legacyValue = { authEnable: 0, register: 0, forget: 0, change: 0 }
    const defaultOpaque = { authEnable: 1, register: 1, forget: 1, change: 1 }
    const policyValue = { authEnable: 1, register: 1, forget: 0, change: 1 }
    await adminPg.query(
      `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
       VALUES ('legacy opaque', 'app.auth.opaque', $1, 'auth')`,
      [JSON.stringify(legacyValue)],
    )
    await settingRepo.extractAppSettingIntoCache()

    // fresh seed 无 sys_policy_value 行：APP:SETTING 投影 descriptor 默认值（旧 seed 语义
    // = 全开），legacy app_setting 遗留行不参与投影；读侧委托 Policy Center 同样返回默认值。
    const cache = await appSettingsRecord()
    expect(JSON.parse(cache['app.auth.opaque'] ?? 'null')).toEqual(defaultOpaque)
    expect(await cacheSettings.getAuthOpaqueConfig()).toEqual(defaultOpaque)
    expect(await settingRepo.findAppSettingByKey('app.auth.opaque')).toEqual(defaultOpaque)

    // 迁移键经通用写通道：委托 Policy Center、删除 legacy 行、刷新投影
    await settingRepo.updateAppSettingByKey('app.auth.opaque', JSON.stringify(policyValue))
    expect(
      await adminPg.query('SELECT 1 FROM app_setting WHERE setting_key = $1', ['app.auth.opaque']),
    ).toEqual([])
    expect(
      await adminPg.query<Array<{ value: unknown; version: number }>>(
        'SELECT value, version FROM sys_policy_value WHERE policy_key = $1',
        ['app.auth.opaque'],
      ),
    ).toEqual([{ value: policyValue, version: 1 }])
    const projected = await appSettingsRecord()
    expect(JSON.parse(projected['app.auth.opaque'] ?? 'null')).toEqual(policyValue)
    expect(await cacheSettings.getAuthOpaqueConfig()).toEqual(policyValue)
    expect(await settingRepo.findAppSettingByKey('app.auth.opaque')).toEqual(policyValue)

    // 再插入 legacy 行并刷新投影：仍不覆盖 Policy Center 权威值
    await adminPg.query(
      `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
       VALUES ('legacy shadow again', 'app.auth.opaque', $1, 'auth')`,
      [JSON.stringify({ authEnable: 0, register: 0, forget: 0, change: 0 })],
    )
    await settingRepo.extractAppSettingIntoCache()
    const stillPolicy = await appSettingsRecord()
    expect(JSON.parse(stillPolicy['app.auth.opaque'] ?? 'null')).toEqual(policyValue)
    expect(await cacheSettings.getAuthOpaqueConfig()).toEqual(policyValue)

    // 迁移键非法 JSON 值：拒绝且不破坏现有权威值
    await expect(
      settingRepo.updateAppSettingByKey('app.auth.opaque', '{bad-json'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    expect(await settingRepo.findAppSettingByKey('app.auth.opaque')).toEqual(policyValue)

    // 退役键：通用写通道拒绝且不落库
    for (const key of ['app.crypto.hkdfInfo', 'app.default.role']) {
      await expect(settingRepo.updateAppSettingByKey(key, '{}')).rejects.toBeInstanceOf(
        WalnutAdminExceptionBadRequest,
      )
      expect(
        await adminPg.query('SELECT 1 FROM app_setting WHERE setting_key = $1', [key]),
      ).toEqual([])
    }

    // 通用设置键：create / updateAppSettingByKey / find 往返 + 缓存刷新；不存在键写入为 no-op
    const created = await settingService.create({
      settingName: 'runtime generic setting',
      settingKey: genericSettingKey,
      settingValue: JSON.stringify({ v: 1 }),
      settingType: 'functional',
    })
    expect(await settingRepo.findAppSettingByKey(genericSettingKey)).toEqual({ v: 1 })
    await settingRepo.updateAppSettingByKey(genericSettingKey, JSON.stringify({ v: 2 }))
    expect(await settingRepo.findAppSettingByKey(genericSettingKey)).toEqual({ v: 2 })
    const genericCache = await appSettingsRecord()
    expect(genericCache[genericSettingKey]).toBe(JSON.stringify({ v: 2 }))
    await expect(
      settingRepo.updateAppSettingByKey('runtime-consumers.missing', '{}'),
    ).resolves.toBeUndefined()
    expect(await settingRepo.findAppSettingByKey('runtime-consumers.missing')).toBeNull()
    await adminPg.query('DELETE FROM app_setting WHERE id = $1', [created.id])
    await settingRepo.extractAppSettingIntoCache()
    expect(await appSettingsRecord()).not.toHaveProperty(genericSettingKey)
  })

  it('mode 表读取失败：preview 族 readFailed 且运行期回落 baseline（不因 modes=[] 误判 enforce）', async () => {
    await setValue('auth.observation.thresholds', {
      windowDays: 1,
      expiryWarningDays: 1,
      minSamples: 0,
      allowDenyRate: 1,
    })
    const policyCenterRepo = app.get(PolicyCenterRepositoryService)
    const spy = vi
      .spyOn(policyCenterRepo, 'listPolicyModes')
      .mockRejectedValue(new Error('simulated mode read failure'))
    try {
      app.get(PolicyCenterRuntimeCache).clear()
      const fallback = await observation.resolveThresholds()
      expect(fallback).toMatchObject({
        decision: {
          decision: 'fallback',
          reason: 'read_failed_fallback',
          readFailed: true,
        },
        thresholds: { windowDays: 30, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
      })

      const effective = await policyCenter.getEffective({ key: 'auth.observation.thresholds' })
      expect(effective.readFailed).toBe(true)
      expect(effective.items[0]).toMatchObject({
        key: 'auth.observation.thresholds',
        source: 'read-failed',
        readFailed: true,
        value: { windowDays: 30, expiryWarningDays: 7, minSamples: 0, allowDenyRate: 0 },
      })
    } finally {
      spy.mockRestore()
    }

    // 恢复后正常应用候选值
    app.get(PolicyCenterRuntimeCache).clear()
    const recovered = await observation.resolveThresholds()
    expect(recovered).toMatchObject({
      decision: { decision: 'applied', reason: 'enforce_applied', readFailed: false },
      thresholds: { windowDays: 1, expiryWarningDays: 1, minSamples: 0, allowDenyRate: 1 },
    })
  })

  it('并发更新两个迁移 key：APP:SETTING 投影两者都保留（per-key 原子合并）', async () => {
    const opaque = { authEnable: 1, register: 1, forget: 0, change: 1 }
    const mfa = { methodsRequiredCount: 2 }
    await Promise.all([
      policyCenter.updateFamilyValueSystem({
        key: 'app.auth.opaque',
        value: opaque,
        reason: 'concurrent projection key opaque',
      }),
      policyCenter.updateFamilyValueSystem({
        key: 'app.auth.mfa',
        value: mfa,
        reason: 'concurrent projection key mfa',
      }),
    ])

    const cache = await appSettingsRecord()
    expect(JSON.parse(cache['app.auth.opaque'] ?? 'null')).toEqual(opaque)
    expect(JSON.parse(cache['app.auth.mfa'] ?? 'null')).toEqual(mfa)
    expect(await cacheSettings.getAuthOpaqueConfig()).toEqual(opaque)
    expect(await cacheSettings.getAuthMfaConfig()).toEqual(mfa)
  })
})
