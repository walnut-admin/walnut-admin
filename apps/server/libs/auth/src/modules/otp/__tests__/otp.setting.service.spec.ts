import { describe, expect, it, vi } from 'vitest'
import { OtpSettingService } from '../otp.setting.service'

/**
 * OtpSettingService 剩余读取口径：email / sms 分别读取对应配置；日预算非正 / 非数字按 0。
 * 遗留 adminSignup 读取方法已随 Policy Center 唯一定源清理，旧字段由 schema 丢弃。
 */
function createService(
  options: { email?: Record<string, unknown>; sms?: Record<string, unknown> } = {},
) {
  const getAuthEmailConfig = vi.fn(async () => options.email ?? {})
  const getAuthSmsConfig = vi.fn(async () => options.sms ?? {})
  const cache = {
    getAuthEmailConfig,
    getAuthSmsConfig,
  } as unknown as ConstructorParameters<typeof OtpSettingService>[0]

  return { service: new OtpSettingService(cache), getAuthEmailConfig, getAuthSmsConfig }
}

describe('otpSettingService：通道配置读取', () => {
  it('email / sms 按通道分别读取对应配置', async () => {
    const { service, getAuthEmailConfig, getAuthSmsConfig } = createService({
      email: {
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 1,
        dailyLimit: 100,
      },
      sms: {
        authEnable: 0,
        sendEnable: 0,
        verifyFigure: 4,
        verifyTtl: 60,
        sendLimit: 2,
        sendTtl: 30,
        newUserSignup: 0,
        dailyLimit: 0,
      },
    })

    await expect(service.getAuthEnabled('email')).resolves.toBe(true)
    await expect(service.getSendEnabled('sms')).resolves.toBe(false)
    await expect(service.getVerifyFigure('sms')).resolves.toBe(4)
    await expect(service.getDailyLimit('email')).resolves.toBe(100)
    expect(getAuthEmailConfig).toHaveBeenCalled()
    expect(getAuthSmsConfig).toHaveBeenCalled()
  })

  it('dailyLimit 缺失 / 非正 / 非数字按 0（不限）', async () => {
    for (const value of [undefined, -1, 0, 'abc']) {
      const { service } = createService({ email: { dailyLimit: value } })
      await expect(service.getDailyLimit('email')).resolves.toBe(0)
    }
  })
})
