import { describe, expect, it } from 'vitest'
import { resolveOtpThrottleType } from '../otp-throttle.guard'

/**
 * 动态 OTP 限流的通道解析：
 * - OTP 登录 verify 的通道在 body `type`（email / sms）；
 * - 身份绑定 `check/:type/:purpose` 的通道在 path param（emailAddress / phoneNumber）。
 * 修复前只读 body.type ⇒ 身份 check 静默落回全局 throttle（发码不受 sendLimit 约束）。
 */
describe('resolveOtpThrottleType', () => {
  it('body.type=email / sms → 原样返回', () => {
    expect(resolveOtpThrottleType({ body: { type: 'email' } })).toBe('email')
    expect(resolveOtpThrottleType({ body: { type: 'sms' } })).toBe('sms')
  })

  it('path param type=emailAddress / phoneNumber → 映射到 email / sms', () => {
    expect(resolveOtpThrottleType({ params: { type: 'emailAddress' } })).toBe('email')
    expect(resolveOtpThrottleType({ params: { type: 'phoneNumber' } })).toBe('sms')
  })

  it('body 只有 identifier（身份 check）→ 交给 path param 判定', () => {
    expect(
      resolveOtpThrottleType({
        body: { identifier: 'a@example.com' },
        params: { type: 'emailAddress' },
      }),
    ).toBe('email')
  })

  it('无法识别的 type → undefined（守卫保留全局配置）', () => {
    expect(resolveOtpThrottleType({})).toBeUndefined()
    expect(resolveOtpThrottleType({ body: { type: 'fax' } })).toBeUndefined()
    expect(resolveOtpThrottleType({ params: { type: 'password' } })).toBeUndefined()
  })
})
