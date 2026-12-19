import { describe, expect, it } from 'vitest'
import { isOtpProviderConfigured } from '../otp-provider.config'

function configOf(values: Record<string, unknown>) {
  return { get: (key: string) => values[key] } as never
}

const SMS = {
  'vendor.ali.OSS.id': 'sms-access-key',
  'vendor.ali.OSS.secret': 'sms-secret',
}

const EMAIL = {
  'email.host': 'smtp.example.com',
  'email.auth.user': 'noreply@example.com',
  'email.defaults.from.address': 'noreply@example.com',
}

/**
 * F-06：Policy Center simulate 与真实 `/auth/capabilities` 共用同一份凭据判据；
 * 缺 ConfigService / 缺键 / 空白串都必须 false（不能写死 true）。
 */
describe('isOtpProviderConfigured：供应商凭据存在性判据', () => {
  it('未注入 ConfigService → 两种通道都 false', () => {
    expect(isOtpProviderConfigured(undefined, 'sms')).toBe(false)
    expect(isOtpProviderConfigured(undefined, 'email')).toBe(false)
  })

  it('缺键 / 空串 / 纯空白 → false', () => {
    expect(isOtpProviderConfigured(configOf({}), 'sms')).toBe(false)
    expect(isOtpProviderConfigured(configOf({}), 'email')).toBe(false)
    expect(
      isOtpProviderConfigured(
        configOf({ 'vendor.ali.OSS.id': '  ', 'vendor.ali.OSS.secret': 'x' }),
        'sms',
      ),
    ).toBe(false)
    expect(
      isOtpProviderConfigured(
        configOf({
          'email.host': 'smtp.example.com',
          'email.auth.user': '',
          'email.defaults.from.address': 'a@b.c',
        }),
        'email',
      ),
    ).toBe(false)
  })

  it('sms：id 与 secret 同时非空才 true；email 凭据不影响 sms', () => {
    expect(isOtpProviderConfigured(configOf(SMS), 'sms')).toBe(true)
    expect(isOtpProviderConfigured(configOf({ ...SMS, 'vendor.ali.OSS.secret': '' }), 'sms')).toBe(
      false,
    )
    expect(isOtpProviderConfigured(configOf(EMAIL), 'sms')).toBe(false)
  })

  it('email：host / user / from 同时非空才 true；sms 凭据不影响 email', () => {
    expect(isOtpProviderConfigured(configOf(EMAIL), 'email')).toBe(true)
    expect(
      isOtpProviderConfigured(configOf({ ...EMAIL, 'email.defaults.from.address': ' ' }), 'email'),
    ).toBe(false)
    expect(isOtpProviderConfigured(configOf(SMS), 'email')).toBe(false)
  })
})
