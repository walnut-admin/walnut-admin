import type { INestApplication } from '@nestjs/common'
import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'
import {
  AuthRefreshSharedService,
  AuthRefreshTokenPgPurgeService,
  PolicyCenterObservationService,
  PolicyCenterRuntimeCache,
  PolicyCenterService,
} from '@walnut-server/auth'
import {
  resolveAuthCleanupConfig,
  resolveAuthCleanupConfigWithPolicy,
  WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
} from '@walnut-server/const/app/cleanup'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { SysUserDeviceRepositoryService } from '@walnut-server/identity'
import { AuthEventBusService } from '@walnut-server/observability'
import { SecurityRiskConfigService } from '@walnut-server/security'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * Policy Center 运行期接线 + observe/enforce 语义（真实 PG + Redis + 全量 AppModule）。
 *
 * 覆盖：
 * - cleanup.retention：RT purge 真实删除按策略窗口；observe 候选不生效；过期 observe 回落 enforce；
 * - risk.thresholds / observation.thresholds：enforce 应用 / observe 不生效；
 * - session.runtime：deviceTrustDays 消费面 enforce/observe；
 * - event-bus.tunables：AuthEventBusService 重启后应用 enforce 值、observe 保持默认；
 * - 安全族拒绝 observe；simulate 只读不写 revision。
 */

const KEYS = [
  'auth.cleanup.retention',
  'auth.risk.thresholds',
  'auth.observation.thresholds',
  'auth.session.runtime',
  'auth.event-bus.tunables',
] as const

const ACTOR = {
  userId: '00000000-0000-4000-8000-000000000099',
  userName: 'policy-runtime-it',
  realm: 'admin',
}

describe('Policy Center runtime wiring (real PG + Redis)', () => {
  let app: INestApplication
  let adminPg: DataSource
  let policyCenter: PolicyCenterService
  let runtime: IPolicyRuntimeResolver
  let purgeService: AuthRefreshTokenPgPurgeService
  let userId = ''
  let deviceId = ''

  async function setValue(key: string, value: unknown): Promise<void> {
    await policyCenter.updateFamilyValueSystem({
      key,
      value,
      reason: 'policy runtime integration wiring',
    })
  }

  async function clearPolicyRows(): Promise<void> {
    for (const key of KEYS) {
      await adminPg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
      await adminPg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
      await adminPg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
    }
    app.get(PolicyCenterRuntimeCache).clear()
  }

  async function setObserve(
    key: string,
    expiresAt: Date = new Date(Date.now() + 5 * 60_000),
  ): Promise<void> {
    const current = await policyCenter.getEffective({ key })
    const mode = (current.items[0]?.configuredMode ?? 'enforce') === 'observe' ? 1 : 0
    await policyCenter.updateMode({
      policyKey: key,
      mode: 'observe',
      expiresAt: expiresAt.toISOString(),
      expectedVersion: mode,
      reason: 'policy runtime integration observe',
      actor: ACTOR,
    })
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    adminPg = getWalnutPgAdminDataSource(app)
    policyCenter = app.get(PolicyCenterService)
    runtime = app.get<IPolicyRuntimeResolver>(WALNUT_ADMIN_POLICY_RUNTIME)
    purgeService = app.get(AuthRefreshTokenPgPurgeService)

    const suffix = randomUUID().slice(0, 8)
    const userRows: Array<{ id: string }> = await adminPg.query(
      'INSERT INTO sys_user (user_name) VALUES ($1) RETURNING id',
      [`policy-runtime-it-${suffix}`],
    )
    userId = userRows[0]!.id
    deviceId = `d1_${randomUUID().replaceAll('-', '').slice(0, 32)}`
    await adminPg.query(
      'INSERT INTO sys_device (device_name, device_id, device_info, ip_history) VALUES ($1, $2, $3::jsonb, ARRAY[]::text[])',
      [`policy-runtime-it-device-${suffix}`, deviceId, '{}'],
    )
  })

  beforeEach(async () => {
    await clearPolicyRows()
  })

  afterAll(async () => {
    if (app === undefined) return
    await clearPolicyRows().catch(() => undefined)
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

  it('auth.cleanup.retention：enforce 应用窗口；observe 候选不生效；过期 observe 回落 enforce', async () => {
    const expired = await policyCenter.getEffective({ key: 'auth.cleanup.retention' })
    expect(expired.items[0]?.source).toBe('default')

    // 默认 7 天：8 天前过期 RT 删除、2 天前保留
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
    async function exists(jti: string): Promise<boolean> {
      const rows: Array<{ count: number }> = await adminPg.query(
        'SELECT count(*)::int AS count FROM auth_refresh_token WHERE jti = $1',
        [jti],
      )
      return (rows[0]?.count ?? 0) > 0
    }

    const oldJti = `it-old-${randomUUID()}`
    const recentJti = `it-recent-${randomUUID()}`
    await insertRt(oldJti, 8)
    await insertRt(recentJti, 2)

    // enforce 7 天（默认）：8d 删除、2d 保留
    await purgeService.purgeExpiredRefreshTokens()
    expect(await exists(oldJti)).toBe(false)
    expect(await exists(recentJti)).toBe(true)

    // 写入候选 1 天 + observe：候选不生效（仍用默认 7 天），2d 行保留
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 1,
      logRetentionDays: 180,
      orphanMinAgeMs: 60 * 60 * 1000,
      dryRun: false,
    })
    await policyCenter.updateMode({
      policyKey: 'auth.cleanup.retention',
      mode: 'observe',
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      expectedVersion: 0,
      reason: 'cleanup observe candidate',
      actor: ACTOR,
    })
    const observed = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(observed.decision.mode).toBe('observe')
    expect(observed.decision.decision).toBe('would_apply')
    expect(observed.decision.value.rtRetentionDays).toBe(7)
    await purgeService.purgeExpiredRefreshTokens()
    expect(await exists(recentJti)).toBe(true)

    // enforce：候选 1 天生效，2d 行被删除
    await policyCenter.updateMode({
      policyKey: 'auth.cleanup.retention',
      mode: 'enforce',
      expectedVersion: 1,
      reason: 'cleanup enforce',
      actor: ACTOR,
    })
    await purgeService.purgeExpiredRefreshTokens()
    expect(await exists(recentJti)).toBe(false)

    // 过期 observe：effective 回落 enforce 并应用候选（1d），2d 新行被删除
    await adminPg.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, revoked, session_id)
       VALUES ($1, $2, $3, $4, $5, true, NULL)`,
      [
        recentJti,
        userId,
        deviceId,
        `enc-${recentJti}`,
        new Date(Date.now() - 2 * 86_400_000).toISOString(),
      ],
    )
    await clearPolicyRows()
    await setValue('auth.cleanup.retention', {
      rtRetentionDays: 1,
      logRetentionDays: 180,
      orphanMinAgeMs: 60 * 60 * 1000,
      dryRun: false,
    })
    await setObserve('auth.cleanup.retention')
    await adminPg.query(
      `UPDATE sys_policy_mode SET expires_at = now() - interval '1 minute'
        WHERE policy_key = 'auth.cleanup.retention'`,
    )
    app.get(PolicyCenterRuntimeCache).clear()
    const expiredObserve = await resolveAuthCleanupConfigWithPolicy(runtime)
    expect(expiredObserve.decision.expired).toBe(true)
    expect(expiredObserve.decision.mode).toBe('enforce')
    expect(expiredObserve.decision.decision).toBe('applied')
    expect(expiredObserve.config.rtRetentionDays).toBe(1)

    await purgeService.purgeExpiredRefreshTokens()
    expect(await exists(recentJti)).toBe(false)
  })

  it('auth.risk.thresholds / auth.observation.thresholds：enforce 应用，observe 不生效但记录决策', async () => {
    const risk = app.get(SecurityRiskConfigService)
    const observation = app.get(PolicyCenterObservationService)

    // 默认基准
    expect((await risk.resolveThresholds()).thresholds.failedLogin.threshold).toBe(5)
    expect((await observation.resolveThresholds()).thresholds).toEqual(
      expect.objectContaining({ windowDays: 30, minSamples: 100 }),
    )

    // observe 候选（风险收紧到 2；观察放宽到 1 天/0 样本）：均不生效
    await setValue('auth.risk.thresholds', {
      failedLoginThreshold: 2,
      rateLimitIp1m: 120,
      rateLimitIp5m: 400,
      rateLimitDevice1m: 120,
      rateLimitUser1m: 120,
      riskLevelHigh: 0.6,
      riskLevelCritical: 0.8,
      deviceNewDays: 1,
      deviceRecentDays: 7,
      userDeviceInactiveDays: 30,
    })
    await setObserve('auth.risk.thresholds')
    const observedRisk = await risk.resolveThresholds()
    expect(observedRisk.thresholds.failedLogin.threshold).toBe(5)
    expect(observedRisk.decision.mode).toBe('observe')
    expect(observedRisk.decision.decision).toBe('would_deny')

    await setValue('auth.observation.thresholds', {
      windowDays: 1,
      expiryWarningDays: 1,
      minSamples: 0,
      allowDenyRate: 1,
    })
    await setObserve('auth.observation.thresholds')
    const observedObservation = await observation.resolveThresholds()
    expect(observedObservation.thresholds).toMatchObject({ windowDays: 30, minSamples: 100 })
    expect(observedObservation.decision.decision).toBe('would_apply')

    // enforce：候选生效
    await policyCenter.updateMode({
      policyKey: 'auth.risk.thresholds',
      mode: 'enforce',
      expectedVersion: 1,
      reason: 'risk enforce',
      actor: ACTOR,
    })
    expect((await risk.resolveThresholds()).thresholds.failedLogin.threshold).toBe(2)
    await policyCenter.updateMode({
      policyKey: 'auth.observation.thresholds',
      mode: 'enforce',
      expectedVersion: 1,
      reason: 'observation enforce',
      actor: ACTOR,
    })
    expect((await observation.resolveThresholds()).thresholds).toMatchObject({
      windowDays: 1,
      minSamples: 0,
      allowDenyRate: 1,
    })
  })

  it('auth.session.runtime：deviceTrustDays / reuseGraceSeconds 消费 enforce 与 observe', async () => {
    const deviceRepo = app.get(SysUserDeviceRepositoryService)
    const refreshShared = app.get(AuthRefreshSharedService)
    const resolveGrace = async () =>
      (
        refreshShared as unknown as { resolveReuseGraceSeconds: () => Promise<number> }
      ).resolveReuseGraceSeconds()

    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(30)
    expect(await resolveGrace()).toBe(10)

    await setValue('auth.session.runtime', { reuseGraceSeconds: 45, deviceTrustDays: 90 })
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(90)
    expect(await resolveGrace()).toBe(45)

    await setObserve('auth.session.runtime')
    // observe：候选不生效，回退代码默认
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(30)
    expect(await resolveGrace()).toBe(10)

    // 过期 observe 回落 enforce：应用候选
    await adminPg.query(
      `UPDATE sys_policy_mode SET expires_at = now() - interval '1 minute'
        WHERE policy_key = 'auth.session.runtime'`,
    )
    app.get(PolicyCenterRuntimeCache).clear()
    expect(await deviceRepo.resolveTrustedExpiredDays()).toBe(90)
    expect(await resolveGrace()).toBe(45)
  })

  it('auth.event-bus.tunables：事件总线重启后 enforce 应用候选，observe 保持默认', async () => {
    const bus = app.get(AuthEventBusService)
    await bus.stop()

    await setValue('auth.event-bus.tunables', {
      publishTimeoutMs: 120,
      socketReconcileIntervalMs: 6000,
    })
    await policyCenter.updateMode({
      policyKey: 'auth.event-bus.tunables',
      mode: 'enforce',
      expectedVersion: 0,
      reason: 'event bus enforce',
      actor: ACTOR,
    })
    await bus.start()
    expect(bus.getConfig().publishTimeoutMs).toBe(120)
    expect(bus.getSocketReconcileIntervalMs()).toBe(6000)
    await bus.stop()

    await policyCenter.updateMode({
      policyKey: 'auth.event-bus.tunables',
      mode: 'observe',
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      expectedVersion: 1,
      reason: 'event bus observe',
      actor: ACTOR,
    })
    await setValue('auth.event-bus.tunables', {
      publishTimeoutMs: 900,
      socketReconcileIntervalMs: 9000,
    })
    await bus.start()
    expect(bus.getConfig().publishTimeoutMs).toBe(500)
    expect(bus.getSocketReconcileIntervalMs()).toBe(60_000)
    await bus.stop()
  })

  it('安全族拒绝 observe；simulate 只读不增 revision', async () => {
    await expect(
      policyCenter.updateMode({
        policyKey: 'app.auth.email',
        mode: 'observe',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        expectedVersion: 0,
        reason: 'should reject',
        actor: ACTOR,
      }),
    ).rejects.toMatchObject({ status: 400 })

    // cleanup 族的 simulate：只读草稿，不写值 / revision
    const before = await adminPg.query<Array<{ count: string }>>(
      'SELECT count(*)::text AS count FROM sys_policy_revision WHERE policy_key = ANY($1::text[])',
      [KEYS],
    )
    const simulated = await policyCenter.simulate({
      matrix: false,
      appSettings: [
        {
          key: 'auth.cleanup.retention',
          value: {
            ...WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
            rtRetentionDays: 14,
          },
        },
      ],
      observation: {
        startedAt: '2026-11-01T00:00:00.000Z',
        now: '2026-12-16T00:00:00.000Z',
        samples: 200,
        denyRate: 0,
      },
    })
    expect(simulated.samples.some((sample) => sample.kind === 'observation-window')).toBe(true)
    const after = await adminPg.query<Array<{ count: string }>>(
      'SELECT count(*)::text AS count FROM sys_policy_revision WHERE policy_key = ANY($1::text[])',
      [KEYS],
    )
    expect(after[0]?.count).toBe(before[0]?.count)
    expect(
      (await policyCenter.getEffective({ key: 'auth.cleanup.retention' })).items[0]?.source,
    ).toBe('default')
    expect(resolveAuthCleanupConfig()).toEqual({
      ...WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS,
    })
  })
})
