import { WalnutAdminConstAppCleanupJob } from '@walnut-server/const/app/cleanup'
import { describe, expect, it } from 'vitest'
import { AuthMetricsService } from '../auth.metrics'
import {
  ALLOWED_AUTH_LABEL_NAMES,
  AUTH_METRIC_LABELS,
  AUTH_METRIC_NAMES,
  FORBIDDEN_AUTH_LABEL_NAMES,
} from '../metrics.const'
import { MetricsService } from '../metrics.service'

/**
 * R3-B0 指标契约：Auth 指标的命名、标签白名单与计数语义。
 *
 * 判据（与 R3 计划 §3.2/§3.3 同一口径）：
 * - 每个 Auth 指标只允许固定枚举标签；禁止 userId / jti / sessionId / deviceId / IP / 原始路由；
 * - 未知标签值统一归一为 `unknown`（防止用户输入把 cardinality 打爆）；
 * - 计数结果可从 registry 读回（单测 / 诊断面），方法调用与指标名一一对应。
 */

describe('auth 指标标签白名单', () => {
  it('指标定义里的标签名全部在白名单内，且不含任何敏感维度', () => {
    const declared = Object.values(AUTH_METRIC_LABELS).flatMap((labels) => labels)

    for (const label of declared) {
      expect(ALLOWED_AUTH_LABEL_NAMES).toContain(label)
    }

    for (const forbidden of FORBIDDEN_AUTH_LABEL_NAMES) {
      expect(declared).not.toContain(forbidden)
    }
  })

  it('白名单外的标签值归一为 unknown（原始用户输入不落标签）', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordLoginAttempt({
      method: 'opaque; DROP TABLE sys_user',
      realm: 'evil-realm',
      clientType: 'evil-client',
      success: true,
    })

    const rendered = await metrics.render()
    expect(rendered).toContain('method="unknown"')
    expect(rendered).toContain('realm="unknown"')
    expect(rendered).toContain('client_type="unknown"')
    expect(rendered).not.toContain('DROP TABLE')
    expect(rendered).not.toContain('evil-client')
  })
})

describe('auth 指标计数', () => {
  it('登录成功 / 失败按 method + realm + client_type + result 分开计数', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordLoginAttempt({
      method: 'opaque',
      realm: 'admin',
      clientType: 'admin-web',
      success: true,
    })
    auth.recordLoginAttempt({
      method: 'opaque',
      realm: 'admin',
      clientType: 'admin-web',
      success: true,
    })
    auth.recordLoginAttempt({
      method: 'opaque',
      realm: 'admin',
      clientType: 'admin-web',
      success: false,
    })

    const metric = metrics.getRegistry().getSingleMetric(AUTH_METRIC_NAMES.loginAttempts)
    const values = await metric?.get()

    expect(values?.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: {
            method: 'opaque',
            realm: 'admin',
            client_type: 'admin-web',
            result: 'success',
          },
          value: 2,
        }),
        expect.objectContaining({
          labels: {
            method: 'opaque',
            realm: 'admin',
            client_type: 'admin-web',
            result: 'failure',
          },
          value: 1,
        }),
      ]),
    )
  })

  it('按 realm + client_type + factor + result 分开计数 MFA verify 成功 / 失败；非法值归一 unknown', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordMfaVerify({
      realm: 'admin',
      clientType: 'admin-web',
      factor: 'totp',
      success: true,
    })
    auth.recordMfaVerify({
      realm: 'admin',
      clientType: 'admin-web',
      factor: 'totp',
      success: true,
    })
    auth.recordMfaVerify({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'webauthn',
      success: false,
    })
    auth.recordMfaVerify({
      realm: 'app',
      clientType: 'mobile-app',
      factor: 'backup_code',
      success: true,
    })
    auth.recordMfaVerify({
      realm: 'alice@example.com',
      clientType: 'evil; DROP TABLE',
      factor: '123456',
      success: false,
    })

    const metric = metrics.getRegistry().getSingleMetric(AUTH_METRIC_NAMES.mfaVerify)
    const values = await metric?.get()

    expect(values?.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: {
            realm: 'admin',
            client_type: 'admin-web',
            factor: 'totp',
            result: 'success',
          },
          value: 2,
        }),
        expect.objectContaining({
          labels: {
            realm: 'admin',
            client_type: 'miniapp',
            factor: 'webauthn',
            result: 'failure',
          },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            realm: 'app',
            client_type: 'mobile-app',
            factor: 'backup_code',
            result: 'success',
          },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            realm: 'unknown',
            client_type: 'unknown',
            factor: 'unknown',
            result: 'failure',
          },
          value: 1,
        }),
      ]),
    )

    const rendered = await metrics.render()
    expect(rendered).toContain('# TYPE walnut_auth_mfa_verify_total counter')
    expect(rendered).not.toContain('alice@example.com')
    expect(rendered).not.toContain('DROP TABLE')
    expect(rendered).not.toContain('123456')
  })

  it('40120-40124 按 code + scope 计数；数字 code 归一为字符串', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordSecurityError({ code: 40120, scope: 'http' })
    auth.recordSecurityError({ code: '40124', scope: 'ws' })
    auth.recordSecurityError({ code: 40124, scope: 'ws' })

    const values = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.securityErrors)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }

    expect(values.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { code: '40120', scope: 'http' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { code: '40124', scope: 'ws' },
          value: 2,
        }),
      ]),
    )
  })

  it('rt reuse / authzVersion 失配 / policy 缓存命中分别计数', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordRtReuse({ clientType: 'admin-web' })
    auth.recordAuthzVersionMismatch({ source: 'http' })
    auth.recordAuthzVersionMismatch({ source: 'ws' })
    auth.recordPolicyCache('hit')
    auth.recordPolicyCache('miss')
    auth.recordPolicyCache('error')

    const registry = metrics.getRegistry()
    const reuse = (await registry.getSingleMetric(AUTH_METRIC_NAMES.rtReuse)?.get()) as {
      values: Array<{ value: number }>
    }
    expect(reuse.values[0]?.value).toBe(1)

    const mismatch = (await registry
      .getSingleMetric(AUTH_METRIC_NAMES.authzVersionMismatch)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(mismatch.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { source: 'http' }, value: 1 }),
        expect.objectContaining({ labels: { source: 'ws' }, value: 1 }),
      ]),
    )

    const policy = (await registry.getSingleMetric(AUTH_METRIC_NAMES.policyCache)?.get()) as {
      values: Array<{ labels: Record<string, string>; value: number }>
    }
    expect(policy.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { result: 'hit' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'miss' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'error' }, value: 1 }),
      ]),
    )
  })

  it('活跃会话 Gauge 按 realm + client_type 设置', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.setActiveSessions({ realm: 'admin', clientType: 'admin-web' }, 3)
    auth.setActiveSessions({ realm: 'app', clientType: 'miniapp' }, 7)

    const values = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.sessionsActive)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }

    expect(values.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { realm: 'admin', client_type: 'admin-web' },
          value: 3,
        }),
        expect.objectContaining({
          labels: { realm: 'app', client_type: 'miniapp' },
          value: 7,
        }),
      ]),
    )
  })

  it('默认进程指标带 walnut_ 前缀（memory / event loop / CPU）', async () => {
    const metrics = new MetricsService()
    const rendered = await metrics.render()

    expect(rendered).toContain('# TYPE walnut_process_cpu_user_seconds_total counter')
    expect(rendered).toContain('# TYPE walnut_nodejs_eventloop_lag_seconds gauge')
  })

  it('render 的 content type 是 Prometheus 文本格式', () => {
    const metrics = new MetricsService()
    expect(metrics.contentType).toContain('text/plain')
    expect(metrics.contentType).toContain('version=0.0.4')
  })
})

describe('准入 observe 指标（K1）：只允许枚举标签', () => {
  it('stage / reason / decision / code 走受控枚举，非法值归一 unknown', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordAdmissionObserve({
      stage: 'access',
      reason: 'realm_inconsistent',
      decision: 'would_deny',
    })
    auth.recordAdmissionObserve({ stage: 'entry', reason: 'metadata_missing', decision: 'allow' })
    auth.recordAdmissionWouldDeny({ code: 40121 })
    auth.recordAdmissionWouldDeny({ code: '40122' })
    auth.recordContextMissing({ stage: 'access' })

    // 非法 / 用户输入不得进入标签
    auth.recordAdmissionObserve({
      stage: 'user-1',
      reason: 'alice@example.com',
      decision: '/auth/login',
    })
    auth.recordAdmissionWouldDeny({ code: '50000' })
    auth.recordContextMissing({ stage: 'device-1' })

    const observe = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.admissionObserve)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(observe.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { stage: 'access', reason: 'realm_inconsistent', decision: 'would_deny' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { stage: 'entry', reason: 'metadata_missing', decision: 'allow' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { stage: 'unknown', reason: 'unknown', decision: 'unknown' },
          value: 1,
        }),
      ]),
    )

    const wouldDeny = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.admissionWouldDeny)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(wouldDeny.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { code: '40121' }, value: 1 }),
        expect.objectContaining({ labels: { code: '40122' }, value: 1 }),
        expect.objectContaining({ labels: { code: 'unknown' }, value: 1 }),
      ]),
    )

    const missing = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.contextMissing)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(missing.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { stage: 'access' }, value: 1 }),
        expect.objectContaining({ labels: { stage: 'unknown' }, value: 1 }),
      ]),
    )

    const rendered = await metrics.render()
    expect(rendered).not.toContain('user-1')
    expect(rendered).not.toContain('alice@example.com')
    expect(rendered).not.toContain('/auth/login')
    expect(rendered).not.toContain('device-1')
  })

  it('清理任务 Gauge：固定 job 维度、毫秒转秒、非法 job 归一 unknown', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.setCleanupState(WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS, {
      lastRunAt: 1_000_000,
      lastSuccessAt: 900_000,
      lastDeleted: 12,
      lastDurationMs: 5_000,
      consecutiveFailures: 2,
      dryRun: true,
    })

    // 用户输入 / 非法值不得进 job 标签
    auth.setCleanupState('purge; DROP TABLE', {
      lastRunAt: 1,
      lastSuccessAt: 1,
      lastDeleted: 1,
      lastDurationMs: 1,
      consecutiveFailures: 0,
      dryRun: false,
    })

    const registry = metrics.getRegistry()
    const success = (await registry
      .getSingleMetric(AUTH_METRIC_NAMES.cleanupLastSuccessTimestamp)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    const deleted = (await registry
      .getSingleMetric(AUTH_METRIC_NAMES.cleanupLastDeleted)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    const duration = (await registry
      .getSingleMetric(AUTH_METRIC_NAMES.cleanupLastDuration)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    const failures = (await registry
      .getSingleMetric(AUTH_METRIC_NAMES.cleanupConsecutiveFailures)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    const dryRun = (await registry.getSingleMetric(AUTH_METRIC_NAMES.cleanupDryRun)?.get()) as {
      values: Array<{ labels: Record<string, string>; value: number }>
    }

    expect(success.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 900,
        }),
        expect.objectContaining({ labels: { cleanup_job: 'unknown' }, value: 0.001 }),
      ]),
    )
    expect(deleted.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 12,
        }),
        expect.objectContaining({ labels: { cleanup_job: 'unknown' }, value: 1 }),
      ]),
    )
    expect(duration.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 5,
        }),
      ]),
    )
    expect(failures.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 2,
        }),
      ]),
    )
    expect(dryRun.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { cleanup_job: WalnutAdminConstAppCleanupJob.PURGE_ORPHAN_SESSIONS },
          value: 1,
        }),
        expect.objectContaining({ labels: { cleanup_job: 'unknown' }, value: 0 }),
      ]),
    )

    const rendered = await metrics.render()
    expect(rendered).not.toContain('DROP TABLE')
  })
})

describe('事件总线 / reconcile 指标（R3-B1）：固定枚举，禁止敏感值', () => {
  it('发布 / 接收 / lag / reconnect 计数；未知 type 归一 unknown', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.setEventBusUp(true)
    auth.recordEventBusPublish({ type: 'auth.session.revoked', result: 'ok' })
    auth.recordEventBusPublish({ type: 'user@example.com', result: 'failure' })
    auth.recordEventBusReceive({ type: 'auth.session.revoked', result: 'ok' })
    auth.recordEventBusReceive({ type: 'auth.session.revoked', result: 'duplicate' })
    auth.recordEventBusReceive({ type: 'auth.not-real', result: 'unknown' })
    auth.observeEventBusLag({ type: 'auth.session.revoked', seconds: -1 })
    auth.recordEventBusReconnect()

    const up = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.eventBusUp)
      ?.get()) as { values: Array<{ value: number }> }
    expect(up.values[0]?.value).toBe(1)

    const publish = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.eventBusPublish)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(publish.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'ok' },
          value: 1,
        }),
        expect.objectContaining({ labels: { type: 'unknown', result: 'failure' }, value: 1 }),
      ]),
    )

    const receive = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.eventBusReceive)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(receive.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'ok' },
          value: 1,
        }),
        expect.objectContaining({
          labels: { type: 'auth.session.revoked', result: 'duplicate' },
          value: 1,
        }),
        expect.objectContaining({ labels: { type: 'unknown', result: 'unknown' }, value: 1 }),
      ]),
    )

    const lag = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.eventBusLag)
      ?.get()) as {
      values: Array<{ labels: Record<string, string>; metricName?: string; value: number }>
    }
    expect(lag.values).toEqual(
      expect.arrayContaining([
        // 负值截 0（sum = 0），count = 1；bucket 只关心存在
        expect.objectContaining({
          metricName: 'walnut_auth_event_bus_lag_seconds_sum',
          labels: { type: 'auth.session.revoked' },
          value: 0,
        }),
        expect.objectContaining({
          metricName: 'walnut_auth_event_bus_lag_seconds_count',
          labels: { type: 'auth.session.revoked' },
          value: 1,
        }),
      ]),
    )

    const rendered = await metrics.render()
    expect(rendered).not.toContain('user@example.com')
    expect(rendered).not.toContain('auth.not-real')
  })

  it('socket reconcile 按固定 reason 计数；last_success 秒值可设置', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordSocketReconcile('session_missing')
    auth.recordSocketReconcile('av_stale')
    auth.recordSocketReconcile('error')
    auth.recordSocketReconcile('user-controlled')
    auth.setSocketReconcileLastSuccess(1_700_000_000)

    const reconcile = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.socketReconcile)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(reconcile.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { reason: 'session_missing' }, value: 1 }),
        expect.objectContaining({ labels: { reason: 'av_stale' }, value: 1 }),
        expect.objectContaining({ labels: { reason: 'error' }, value: 1 }),
        expect.objectContaining({ labels: { reason: 'unknown' }, value: 1 }),
      ]),
    )

    const lastSuccess = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.socketReconcileLastSuccess)
      ?.get()) as { values: Array<{ value: number }> }
    expect(lastSuccess.values[0]?.value).toBe(1_700_000_000)
  })

  it('sign 请求按 version / client_type / result / 受控 reason 计数；非法值归 unknown', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordSignRequest({
      version: '2',
      clientType: 'admin-web',
      result: 'success',
      reason: 'ok',
    })
    auth.recordSignRequest({
      version: '1',
      clientType: 'miniapp',
      result: 'rejected',
      reason: 'v1_rejected_required_v2_endpoint',
    })
    auth.recordSignRequest({
      version: 'evil-version',
      clientType: 'evil-client',
      result: 'whatever',
      reason: '/w/v1/secret?token=abc',
    })

    const sign = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.signRequests)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(sign.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: { version: '2', client_type: 'admin-web', result: 'success', reason: 'ok' },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            version: '1',
            client_type: 'miniapp',
            result: 'rejected',
            reason: 'v1_rejected_required_v2_endpoint',
          },
          value: 1,
        }),
        expect.objectContaining({
          labels: {
            version: 'unknown',
            client_type: 'unknown',
            result: 'rejected',
            reason: 'unknown',
          },
          value: 1,
        }),
      ]),
    )
    const rendered = await metrics.render()
    expect(rendered).not.toContain('evil-client')
    expect(rendered).not.toContain('secret')
  })

  it('sign 响应签名结果只接受 signed / skipped / error；非法值归 error', async () => {
    const metrics = new MetricsService()
    const auth = new AuthMetricsService(metrics)

    auth.recordSignResponse('signed')
    auth.recordSignResponse('skipped')
    auth.recordSignResponse('error')
    auth.recordSignResponse('user-controlled')

    const responses = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.signResponses)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(responses.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { result: 'signed' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'skipped' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'error' }, value: 2 }),
      ]),
    )
  })
})
