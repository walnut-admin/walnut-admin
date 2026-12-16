import { describe, expect, it, vi } from 'vitest'
import { SysUserDeviceRepositoryService } from '../user_device.repo.service'

/**
 * device trust 到期天数的配置口径。
 *
 * 旧实现是 `trustedExpiredDays = 30` 的硬编码常量；产品需要能按部署调整「信任设备
 * 保留多久」。默认值必须保持 30 天，脏配置（非数字 / 0 / 负数）回落默认值，
 * 不能因为配置写错就把信任期变成 0 或 NaN。
 */

const BASE = new Date('2026-01-01T00:00:00.000Z')

function createRepo(trustDays: unknown) {
  const configService = {
    get: vi.fn((key: string) => (key === 'auth.device.trustDays' ? trustDays : undefined)),
  }

  return new SysUserDeviceRepositoryService({} as never, configService as never)
}

function daysFromBase(date: Date) {
  return (date.getTime() - BASE.getTime()) / (24 * 60 * 60 * 1000)
}

describe('getTrustedExpiredAt：信任期可配置（默认 30 天）', () => {
  it('未配置 ⇒ 从给定时间起算 30 天', () => {
    const repo = createRepo(undefined)

    expect(daysFromBase(repo.getTrustedExpiredAt(BASE))).toBe(30)
  })

  it('配置 7 ⇒ 从给定时间起算 7 天', () => {
    const repo = createRepo(7)

    expect(daysFromBase(repo.getTrustedExpiredAt(BASE))).toBe(7)
  })

  it('配置 0 / 负数 / 非数字 ⇒ 回落 30 天（不允许信任期归零或 NaN）', () => {
    expect(daysFromBase(createRepo(0).getTrustedExpiredAt(BASE))).toBe(30)
    expect(daysFromBase(createRepo(-1).getTrustedExpiredAt(BASE))).toBe(30)
    expect(daysFromBase(createRepo('abc').getTrustedExpiredAt(BASE))).toBe(30)
  })

  it('不传起点 ⇒ 以当前时间为基准（不改变既有调用约定）', () => {
    const repo = createRepo(2)
    const before = Date.now()

    const expiredAt = repo.getTrustedExpiredAt().getTime()

    expect(expiredAt).toBeGreaterThanOrEqual(before + 2 * 24 * 60 * 60 * 1000)
    expect(expiredAt).toBeLessThan(before + 2.1 * 24 * 60 * 60 * 1000)
  })
})

function createPolicyRepo(mode: 'enforce' | 'observe', value: unknown) {
  const resolveRuntimePolicy = vi.fn(async (_key: string, options: { baseline: unknown }) => ({
    key: 'auth.session.runtime',
    value: mode === 'enforce' ? value : options.baseline,
    candidate: value,
    mode,
    configuredMode: mode,
    expired: false,
    source: 'policy-center',
    version: 1,
    readFailed: false,
    decision: mode === 'enforce' ? 'applied' : 'would_apply',
    reason: mode === 'enforce' ? 'enforce_applied' : 'observe_would_apply',
    changed: true,
    note: null,
  }))
  const runtime = { resolveRuntimePolicy }
  const configService = { get: () => undefined }
  return {
    repo: new SysUserDeviceRepositoryService({} as never, configService as never, runtime as never),
    resolveRuntimePolicy,
  }
}

describe('resolveTrustedExpiredAt：Policy Center auth.session.runtime.deviceTrustDays', () => {
  it('enforce：应用候选信任期（90 天）', async () => {
    const { repo, resolveRuntimePolicy } = createPolicyRepo('enforce', {
      reuseGraceSeconds: 10,
      deviceTrustDays: 90,
    })
    expect(daysFromBase(await repo.resolveTrustedExpiredAt(BASE))).toBe(90)
    expect(resolveRuntimePolicy).toHaveBeenCalledWith(
      'auth.session.runtime',
      expect.objectContaining({ baseline: { reuseGraceSeconds: 10, deviceTrustDays: 30 } }),
    )
  })

  it('observe：候选值不生效，仍用默认 30 天', async () => {
    const { repo } = createPolicyRepo('observe', { reuseGraceSeconds: 10, deviceTrustDays: 90 })
    expect(daysFromBase(await repo.resolveTrustedExpiredAt(BASE))).toBe(30)
  })

  it('enforce 越界 / 非法候选回落默认 30 天；未注入运行时用配置默认 30', async () => {
    for (const value of [
      { reuseGraceSeconds: 10, deviceTrustDays: 0 },
      { reuseGraceSeconds: 10, deviceTrustDays: 366 },
      { reuseGraceSeconds: 10, deviceTrustDays: 1.5 },
    ]) {
      const { repo } = createPolicyRepo('enforce', value)
      expect(daysFromBase(await repo.resolveTrustedExpiredAt(BASE))).toBe(30)
    }
    expect(daysFromBase(await createRepo(undefined).resolveTrustedExpiredAt(BASE))).toBe(30)
  })
})
