import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { OtpAbuseService } from '../otp-abuse.service'

/**
 * BE-02：OTP 防滥用不再按 realm 跳过（`clientType` 自报不可信）。
 * 判据：admin realm 的 send / verify 同样触发冷却、标识/IP/设备配额与验证失败锁；
 * 不再存在「声明 admin-web 即绕过 app 侧限制」的旁路。
 */

function makeService(options: { failures?: number } = {}) {
  const cache = {
    setIfAbsent: vi.fn(async () => true),
    incr: vi.fn(async () => 1),
    getNumber: vi.fn(async () => options.failures ?? 0),
    del: vi.fn(async () => null),
    redis: { ttl: vi.fn(async () => 42) },
  }
  const setting = { getDailyLimit: vi.fn(async () => 0) }
  const service = new OtpAbuseService(cache as never, setting as never)
  return { service, cache }
}

describe('otpAbuseService：限流不按 realm 跳过（BE-02）', () => {
  it('admin realm send 同样执行冷却 + 标识小时/天（+ IP/设备）', async () => {
    const { service, cache } = makeService()

    await service.assertSendAllowed({
      type: 'email',
      canonicalIdentifier: 'a@b.c',
      realm: 'admin',
      ip: '203.0.113.9',
      deviceId: 'd1_dev',
    })

    expect(cache.setIfAbsent).toHaveBeenCalledOnce()
    // 标识小时 / 标识天 / IP / 设备 四档 incr
    expect(cache.incr).toHaveBeenCalledTimes(4)
  })

  it('admin realm 冷却已存在 → 42901 cooldown（不能靠声明 admin-web 绕过）', async () => {
    const { service, cache } = makeService()
    cache.setIfAbsent.mockResolvedValueOnce(false)

    await expect(
      service.assertSendAllowed({
        type: 'email',
        canonicalIdentifier: 'a@b.c',
        realm: 'admin',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)

    expect(cache.incr).not.toHaveBeenCalled()
  })

  it('admin realm 验证端同样执行每标识失败锁与计数/清除', async () => {
    const locked = makeService({ failures: 10 })
    await expect(
      locked.service.assertVerifyAllowed({
        type: 'email',
        canonicalIdentifier: 'a@b.c',
        realm: 'admin',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)

    const recording = makeService()
    await recording.service.recordVerifyFailure({
      type: 'email',
      canonicalIdentifier: 'a@b.c',
      realm: 'admin',
    })
    expect(recording.cache.incr).toHaveBeenCalledOnce()

    await recording.service.clearVerifyFailures({
      type: 'email',
      canonicalIdentifier: 'a@b.c',
      realm: 'admin',
    })
    expect(recording.cache.del).toHaveBeenCalledOnce()
  })
})
