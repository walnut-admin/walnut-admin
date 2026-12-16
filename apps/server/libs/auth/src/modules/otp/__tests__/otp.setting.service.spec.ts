import { describe, expect, it, vi } from 'vitest'
import { OtpSettingService } from '../otp.setting.service'

/**
 * `app.auth.<email|sms>.adminSignup` 解析口径（BE-02）：
 * 只认 `1` / `"1"` / `true`；缺字段（旧配置行）按关闭处理，不能把 admin realm 自助注册放开。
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

describe('otpSettingService：adminSignup 开关解析', () => {
  it.each([0, '0', false, undefined, null, '', 2])('adminSignup=%s → false', async (value) => {
    const { service, getAuthEmailConfig } = createService({ email: { adminSignup: value } })

    await expect(service.getAdminSignupEnabled('email')).resolves.toBe(false)
    expect(getAuthEmailConfig).toHaveBeenCalledTimes(1)
  })

  it.each([1, '1', true])('adminSignup=%s → true', async (value) => {
    const { service } = createService({ sms: { adminSignup: value } })

    await expect(service.getAdminSignupEnabled('sms')).resolves.toBe(true)
  })

  it('旧配置行缺 adminSignup 字段 → 按关闭处理', async () => {
    const { service } = createService({
      email: { authEnable: 1, newUserSignup: 1 },
      sms: { authEnable: 1, newUserSignup: 1 },
    })

    await expect(service.getAdminSignupEnabled('email')).resolves.toBe(false)
    await expect(service.getAdminSignupEnabled('sms')).resolves.toBe(false)
  })

  it('email / sms 按通道分别读取对应配置', async () => {
    const { service, getAuthEmailConfig, getAuthSmsConfig } = createService({
      email: { adminSignup: 1 },
      sms: { adminSignup: 0 },
    })

    await expect(service.getAdminSignupEnabled('email')).resolves.toBe(true)
    await expect(service.getAdminSignupEnabled('sms')).resolves.toBe(false)
    expect(getAuthEmailConfig).toHaveBeenCalledTimes(1)
    expect(getAuthSmsConfig).toHaveBeenCalledTimes(1)
  })
})
