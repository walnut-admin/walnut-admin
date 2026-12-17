import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './helpers/client'
import type { FullChainActor } from './helpers/full-chain-fixture'
import {
  buildAuthCleanupMetricKey,
  WalnutAdminConstAppCleanupJob,
} from '@walnut-server/const/app/cleanup'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SERVER_E2E_METRICS_TOKEN, serverE2eIdentity } from './helpers/const'
import { createFullChainActor } from './helpers/full-chain-fixture'
import { countDevDbRunKeys, createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * 真实子进程运行期策略验证：
 * - catalog observeStrategy / 安全族 observe 拒绝（真实 HTTP）；
 * - auth.risk.thresholds observe → would_deny 指标、enforce → applied 指标、更新后缓存立即失效；
 * - /internal/metrics 读回 auth.cleanup.retention 对应清理记录（dry-run/删除数 Gauge）。
 */

const identity = serverE2eIdentity()
const CODE = WalnutAdminConstAppResponseCode
const RISK_KEY = 'auth.risk.thresholds'
const SECURITY_KEY = 'app.auth.mfa'
const POLICY_KEYS = [RISK_KEY, SECURITY_KEY] as const
const REASON = 'policy runtime server-e2e test'

const BASE_RISK = {
  failedLoginThreshold: 5,
  rateLimitIp1m: 120,
  rateLimitIp5m: 400,
  rateLimitDevice1m: 120,
  rateLimitUser1m: 120,
  riskLevelHigh: 0.6,
  riskLevelCritical: 0.8,
  deviceNewDays: 1,
  deviceRecentDays: 7,
  userDeviceInactiveDays: 30,
}

function codeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as { code?: unknown } | null
  return typeof body?.code === 'number' ? body.code : response.status
}

function expectCode(response: ServerE2eHttpResponse, code: number, label: string): void {
  expect(response.status, `${label} HTTP`).toBe(200)
  expect(codeOf(response), `${label} code`).toBe(code)
}

function dataOf<T>(response: ServerE2eHttpResponse, label: string): T {
  if (response.status !== 200 || codeOf(response) !== CODE.SUCCESS) {
    throw new Error(`[policy-runtime-e2e] ${label} failed: code=${codeOf(response)}`)
  }
  return (response.body as { data: T }).data
}

async function metricsText(): Promise<string> {
  const response = await fetch(`${identity.baseUrl}/internal/metrics`, {
    headers: { authorization: `Bearer ${SERVER_E2E_METRICS_TOKEN}` },
  })
  expect(response.status).toBe(200)
  return response.text()
}

function parseMetricSum(text: string, name: string, labels: Record<string, string>): number {
  let total = 0
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(`${name}{`)) continue
    const rest = line.slice(name.length + 1)
    const close = rest.lastIndexOf('}')
    if (close < 0) continue
    const labelPart = rest.slice(0, close)
    const value = Number.parseFloat(
      rest
        .slice(close + 1)
        .trim()
        .split(/\s+/)[0] ?? '0',
    )
    const parsed = Object.fromEntries(
      [...labelPart.matchAll(/(\w+)="([^"]*)"/g)].map((match) => [match[1], match[2]]),
    )
    if (Object.entries(labels).every(([key, expected]) => parsed[key] === expected)) {
      total += Number.isFinite(value) ? value : 0
    }
  }
  return total
}

describe('server-e2e：Policy Center runtime / 观察指标 / 清理记录（真实子进程）', () => {
  let pg: Client
  let redis: RedisClientType
  let actor: FullChainActor

  async function cleanupPolicyRows(): Promise<void> {
    await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = ANY($1::text[])', [
      POLICY_KEYS,
    ])
    await pg.query('DELETE FROM sys_policy_value WHERE policy_key = ANY($1::text[])', [POLICY_KEYS])
    await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = ANY($1::text[])', [POLICY_KEYS])
  }

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()
    await cleanupPolicyRows()
    actor = await createFullChainActor({ identity, pg, redis })
  })

  afterAll(async () => {
    const failures: string[] = []
    try {
      await cleanupPolicyRows()
    } catch (error) {
      failures.push(`清理策略行失败：${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      await actor?.restore()
    } catch (error) {
      failures.push(`恢复 actor 失败：${error instanceof Error ? error.message : String(error)}`)
    }
    await pg?.end().catch(() => undefined)
    await redis?.quit().catch(() => undefined)
    expect(await countDevDbRunKeys(identity.runId)).toBe(0)
    if (failures.length > 0) {
      throw new Error(`[policy-runtime-e2e] afterAll 失败：\n- ${failures.join('\n- ')}`)
    }
  })

  it('catalog observeStrategy / 安全族 observe 拒绝；风险 observe → would_deny、enforce → applied、值更新后缓存立即生效', async () => {
    const catalog = dataOf<{
      descriptors: Array<{ key: string; observeAllowed: boolean; observeStrategy: string }>
    }>(await actor.rootClient.root('GET', '/system/policy-center/catalog'), 'catalog')
    expect(catalog.descriptors.find((entry) => entry.key === RISK_KEY)).toMatchObject({
      observeAllowed: true,
      observeStrategy: 'preview',
    })
    expect(catalog.descriptors.find((entry) => entry.key === SECURITY_KEY)).toMatchObject({
      observeAllowed: false,
      observeStrategy: 'enforce-only',
    })

    expectCode(
      await actor.rootClient.root('PATCH', '/system/policy-center/modes', {
        policyKey: SECURITY_KEY,
        mode: 'observe',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        expectedVersion: 0,
        reason: REASON,
      }),
      CODE.BAD_REQUEST_DATA_ERROR,
      'security observe rejected',
    )

    const observeCandidate = {
      ...BASE_RISK,
      failedLoginThreshold: 2,
      riskLevelHigh: 0.4,
    }
    expectCode(
      await actor.rootClient.root('PATCH', '/system/policy-center/app-settings', {
        key: RISK_KEY,
        value: observeCandidate,
        expectedVersion: 0,
        reason: REASON,
      }),
      CODE.SUCCESS,
      'risk observe candidate value',
    )
    expectCode(
      await actor.rootClient.root('PATCH', '/system/policy-center/modes', {
        policyKey: RISK_KEY,
        mode: 'observe',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        expectedVersion: 0,
        reason: REASON,
      }),
      CODE.SUCCESS,
      'risk observe mode',
    )

    const observeLabels = {
      policy_key: RISK_KEY,
      version: '1',
      mode: 'observe',
      decision: 'would_deny',
      reason: 'observe_would_deny',
    }
    const observeBefore = parseMetricSum(
      await metricsText(),
      'walnut_auth_policy_runtime_decisions_total',
      observeLabels,
    )
    // 真实请求穿过 RiskGuard → SecurityRiskConfigService.resolveThresholds
    expectCode(
      await actor.rootClient.root('GET', `/system/policy-center/effective?key=${RISK_KEY}`),
      CODE.SUCCESS,
      'request under observe risk policy',
    )
    const observeAfter = parseMetricSum(
      await metricsText(),
      'walnut_auth_policy_runtime_decisions_total',
      observeLabels,
    )
    expect(observeAfter).toBeGreaterThanOrEqual(observeBefore + 1)

    expectCode(
      await actor.rootClient.root('PATCH', '/system/policy-center/modes', {
        policyKey: RISK_KEY,
        mode: 'enforce',
        expectedVersion: 1,
        reason: REASON,
      }),
      CODE.SUCCESS,
      'risk enforce mode',
    )
    const appliedLabels = {
      policy_key: RISK_KEY,
      version: '1',
      mode: 'enforce',
      decision: 'applied',
      reason: 'enforce_applied',
    }
    const appliedBefore = parseMetricSum(
      await metricsText(),
      'walnut_auth_policy_runtime_decisions_total',
      appliedLabels,
    )
    expectCode(
      await actor.rootClient.root('GET', `/system/policy-center/effective?key=${RISK_KEY}`),
      CODE.SUCCESS,
      'request under enforce risk policy',
    )
    expect(
      parseMetricSum(
        await metricsText(),
        'walnut_auth_policy_runtime_decisions_total',
        appliedLabels,
      ),
    ).toBeGreaterThanOrEqual(appliedBefore + 1)

    // 更新值 → 版本 2 立即生效（不等待运行期 2s 缓存 TTL）
    expectCode(
      await actor.rootClient.root('PATCH', '/system/policy-center/app-settings', {
        key: RISK_KEY,
        value: { ...BASE_RISK, failedLoginThreshold: 3, rateLimitIp1m: 90 },
        expectedVersion: 1,
        reason: REASON,
      }),
      CODE.SUCCESS,
      'risk value update',
    )
    const nextLabels = { ...appliedLabels, version: '2' }
    const nextBefore = parseMetricSum(
      await metricsText(),
      'walnut_auth_policy_runtime_decisions_total',
      nextLabels,
    )
    expectCode(
      await actor.rootClient.root('GET', `/system/policy-center/effective?key=${RISK_KEY}`),
      CODE.SUCCESS,
      'request after risk value update',
    )
    expect(
      parseMetricSum(await metricsText(), 'walnut_auth_policy_runtime_decisions_total', nextLabels),
    ).toBeGreaterThanOrEqual(nextBefore + 1)
  })

  it('/internal/metrics 读回清理任务记录（dry-run / last_deleted Gauge）', async () => {
    const job = WalnutAdminConstAppCleanupJob.PURGE_AUTH_LOGS
    const key = buildAuthCleanupMetricKey(job)
    const previous = await redis.get(key)
    try {
      await redis.set(
        key,
        JSON.stringify({
          lastRunAt: Date.now(),
          lastSuccessAt: Date.now(),
          lastDeleted: 7,
          lastDurationMs: 250,
          consecutiveFailures: 0,
          dryRun: true,
        }),
      )
      const text = await metricsText()
      expect(parseMetricSum(text, 'walnut_auth_cleanup_dry_run', { cleanup_job: job })).toBe(1)
      expect(parseMetricSum(text, 'walnut_auth_cleanup_last_deleted', { cleanup_job: job })).toBe(7)
    } finally {
      if (previous === null) {
        await redis.unlink(key)
      } else {
        await redis.set(key, previous)
      }
    }
  })
})
