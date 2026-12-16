import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import { SecurityRiskFailedLoginService } from '../modules/failedLogin.service'
import {
  IRiskThresholdPolicyValue,
  isRiskThresholdPolicyValueStricter,
  normalizeRiskThresholdPolicyValue,
  SecurityRiskConfigService,
  WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS,
} from '../risk.config.service'

/**
 * auth.risk.thresholds 消费语义：
 * - enforce 应用候选阈值；
 * - observe 不应用候选（用代码常量基准），记录 would_apply / would_deny；
 * - 读取失败 / 非法 / 倒挂阈值回落默认；
 * - observe 下既有安全拒绝路径（失败登录锁定）保持基准阈值，不被候选放宽或收紧。
 */

function fakeResolution(
  overrides: Record<string, unknown>,
  value?: Partial<IRiskThresholdPolicyValue>,
) {
  const baseline = { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS }
  return {
    key: 'auth.risk.thresholds',
    value: { ...baseline, ...(value ?? {}) },
    candidate: value === undefined ? null : { ...baseline, ...value },
    mode: 'enforce',
    configuredMode: 'enforce',
    expired: false,
    source: 'policy-center',
    version: 3,
    readFailed: false,
    decision: 'applied',
    reason: 'enforce_applied',
    changed: true,
    note: null,
    ...overrides,
  }
}

function createConfig(resolution: unknown): SecurityRiskConfigService {
  const runtime: IPolicyRuntimeResolver = {
    resolveRuntimePolicy: vi.fn(async () => resolution),
  } as unknown as IPolicyRuntimeResolver
  return new SecurityRiskConfigService(runtime)
}

describe('securityRiskConfigService · auth.risk.thresholds', () => {
  it('未注入运行时 / 读取失败：使用代码默认基准值', async () => {
    const bare = new SecurityRiskConfigService()
    const bareResolved = await bare.resolveThresholds()
    expect(bareResolved.value).toEqual(WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS)
    expect(bareResolved.decision.decision).toBe('default')

    const failed = createConfig(
      fakeResolution(
        {
          source: 'read-failed',
          readFailed: true,
          decision: 'fallback',
          reason: 'read_failed_fallback',
        },
        undefined,
      ),
    )
    const resolved = await failed.resolveThresholds()
    expect(resolved.value).toEqual(WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS)
    expect(resolved.decision.decision).toBe('fallback')
  })

  it('enforce：候选阈值映射到 nested 配置', async () => {
    const config = createConfig(
      fakeResolution(
        { mode: 'enforce', configuredMode: 'enforce' },
        {
          failedLoginThreshold: 2,
          rateLimitIp1m: 50,
          rateLimitIp5m: 200,
          rateLimitDevice1m: 60,
          rateLimitUser1m: 70,
          riskLevelHigh: 0.5,
          riskLevelCritical: 0.75,
          deviceNewDays: 3,
          deviceRecentDays: 10,
          userDeviceInactiveDays: 14,
        },
      ),
    )
    const resolved = await config.resolveThresholds()
    expect(resolved.thresholds).toEqual({
      device: { newDeviceDays: 3, recentDeviceDays: 10 },
      userDevice: { inactiveDays: 14 },
      failedLogin: { threshold: 2 },
      rate: { ip1m: 50, ip5m: 200, device1m: 60, user1m: 70 },
    })
    expect(resolved.riskLevel).toMatchObject({ critical: 0.75, high: 0.5 })
    expect(resolved.decision.decision).toBe('applied')
  })

  it('observe：候选值不生效（返回基准），would_deny 由收紧谓词驱动', async () => {
    const stricter = createConfig(
      fakeResolution(
        {
          mode: 'observe',
          configuredMode: 'observe',
          value: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS },
          candidate: {
            ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS,
            failedLoginThreshold: 2,
            riskLevelHigh: 0.4,
          },
          decision: 'would_deny',
          reason: 'observe_would_deny',
        },
        { failedLoginThreshold: 2, riskLevelHigh: 0.4 },
      ),
    )
    const resolved = await stricter.resolveThresholds()
    expect(resolved.thresholds).toEqual({
      device: { newDeviceDays: 1, recentDeviceDays: 7 },
      userDevice: { inactiveDays: 30 },
      failedLogin: { threshold: 5 },
      rate: { ip1m: 120, ip5m: 400, device1m: 120, user1m: 120 },
    })
    expect(resolved.riskLevel).toMatchObject({ critical: 0.8, high: 0.6 })
    expect(resolved.decision.mode).toBe('observe')
    expect(resolved.decision.decision).toBe('would_deny')
  })

  it('归一：越界 / 非整数 / 高低阈值倒挂回落默认', () => {
    expect(
      normalizeRiskThresholdPolicyValue({
        failedLoginThreshold: 0,
        rateLimitIp1m: 1.5,
        riskLevelHigh: 0.9,
        riskLevelCritical: 0.5,
        deviceNewDays: 999,
      }),
    ).toEqual(WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS)

    expect(
      isRiskThresholdPolicyValueStricter(
        { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS, failedLoginThreshold: 3 },
        { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS },
      ),
    ).toBe(true)
    expect(
      isRiskThresholdPolicyValueStricter(
        { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS, failedLoginThreshold: 10 },
        { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS },
      ),
    ).toBe(false)
  })
})

describe('securityRiskFailedLoginService · observe vs enforce 消费', () => {
  function createRedisFake() {
    const hashes = new Map<string, Map<string, string>>()
    const get = (key: string) => hashes.get(key) ?? new Map<string, string>()
    const ensure = (key: string) => {
      let hash = hashes.get(key)
      if (!hash) {
        hash = new Map<string, string>()
        hashes.set(key, hash)
      }
      return hash
    }
    return {
      hIncrBy: async (key: string, field: string, inc: number) => {
        const hash = ensure(key)
        const next = Number.parseInt(hash.get(field) ?? '0', 10) + inc
        hash.set(field, String(next))
        return next
      },
      hSet: async (key: string, values: Record<string, string | number>) => {
        const hash = ensure(key)
        for (const [field, value] of Object.entries(values)) hash.set(field, String(value))
        return 1
      },
      expire: async () => 1,
      hGetAll: async (key: string) => Object.fromEntries(get(key)),
      hGet: async (key: string, field: string) => get(key).get(field) ?? null,
      sAdd: async () => 1,
      sRem: async () => 0,
      sMembers: async () => [],
      del: async () => 0,
    }
  }

  function createFailedLogin(config: SecurityRiskConfigService) {
    const redis = createRedisFake()
    const sharedIp = { addToTemporaryBlacklist: vi.fn(async () => undefined) }
    const service = new SecurityRiskFailedLoginService(
      { getClient: () => redis } as never,
      config,
      sharedIp as never,
      {
        runWithLock: async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
      } as never,
    )
    return { service, sharedIp }
  }

  function payload(deviceId: string) {
    return {
      identifier: 'user@example.com',
      loginType: 'opaque',
      deviceId,
      ip: '203.0.113.9',
      reason: 'response.40103',
      countTowardsIdentifierLock: true,
    }
  }

  it('observe 候选阈值=2 不生效：2 次失败仍按基准 5 不锁', async () => {
    const config = createConfig(
      fakeResolution(
        {
          mode: 'observe',
          configuredMode: 'observe',
          value: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS },
          candidate: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS, failedLoginThreshold: 2 },
          decision: 'would_deny',
          reason: 'observe_would_deny',
        },
        { failedLoginThreshold: 2 },
      ),
    )
    const { service, sharedIp } = createFailedLogin(config)

    await service.collect(payload('d-1') as never)
    await service.collect(payload('d-2') as never)

    await expect(
      service.assertIdentifierNotLocked('user@example.com', '203.0.113.9'),
    ).resolves.toBe(undefined)
    expect(sharedIp.addToTemporaryBlacklist).not.toHaveBeenCalled()
  })

  it('enforce 候选阈值=2 生效：2 次失败后锁定（基准 5 下不锁）', async () => {
    const config = createConfig(
      fakeResolution(
        {
          mode: 'enforce',
          configuredMode: 'enforce',
          value: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS, failedLoginThreshold: 2 },
          candidate: { ...WALNUT_ADMIN_RISK_THRESHOLD_DEFAULTS, failedLoginThreshold: 2 },
          decision: 'applied',
          reason: 'enforce_applied',
        },
        { failedLoginThreshold: 2 },
      ),
    )
    const { service, sharedIp } = createFailedLogin(config)

    await service.collect(payload('d-1') as never)
    await service.collect(payload('d-1') as never)

    await expect(
      service.assertIdentifierNotLocked('user@example.com', '203.0.113.9'),
    ).rejects.toMatchObject({ status: 429 })
    expect(sharedIp.addToTemporaryBlacklist).toHaveBeenCalled()
  })
})
