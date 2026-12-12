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
