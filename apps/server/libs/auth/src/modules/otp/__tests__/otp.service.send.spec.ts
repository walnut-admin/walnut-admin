import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { OtpService } from '../otp.service'

/**
 * OTP 发送前的注册校验。
 * 判据：
 * - 登录身份存在 → 照常发码（不做账号状态泄露；状态判断留在 verify）；
 * - 身份不存在且 `newUserSignup=false` → 静默 no-op（返回 true、不发码），
 * 不把「该地址能否注册」变成匿名端点上的可枚举信号；
 * - 身份不存在但允许注册 → 照常发码（新用户首次登录）；
 * - 发送使用**规范化后的标识**，并先过 app realm 多维限流 / 日预算。
 */

function makeService(options: { identity: unknown; signup: boolean }) {
  const otpShared = { sendVerifyCode: vi.fn(async () => true) }
  const settingService = {
    getNewUserSignup: vi.fn(async () => options.signup),
    getDailyLimit: vi.fn(async () => 0),
  }
  const identityShared = {
    normalizeLoginValue: vi.fn((_type: string, value: string) => value.trim().toLowerCase()),
    findLoginIdentity: vi.fn(async () => options.identity),
  }
  const otpAbuse = {
    assertSendAllowed: vi.fn(async () => undefined),
    consumeDailyBudget: vi.fn(async () => undefined),
  }

  const service = new OtpService(
    {} as never,
    {} as never,
    {} as never,
    identityShared as never,
    {} as never,
    settingService as never,
    {} as never,
    otpShared as never,
    new AuthPolicyService(),
    otpAbuse as never,
  )

  return { service, otpShared, settingService, identityShared, otpAbuse }
}

describe('otpService.sendVerifyCode：发送前注册校验', () => {
  it('身份存在 → 照常发码（发送前不判断账号状态）', async () => {
    const mocks = makeService({ identity: { id: 'identity-1' }, signup: false })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')
    expect(mocks.settingService.getNewUserSignup).not.toHaveBeenCalled()
  })

  it('身份不存在且 newUserSignup=false → 静默 no-op（返回 true、不发码、不扣日预算）', async () => {
    const mocks = makeService({ identity: null, signup: false })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    expect(mocks.identityShared.findLoginIdentity).toHaveBeenCalledWith('emailAddress', 'a@b.c')
    expect(mocks.otpAbuse.consumeDailyBudget).not.toHaveBeenCalled()
  })

  it('身份不存在但允许注册 → 照常发码（新用户首次登录）', async () => {
    const mocks = makeService({ identity: null, signup: true })

    await expect(mocks.service.sendVerifyCode('sms', '13800000000', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('sms', '13800000000', 'zh_CN')
    expect(mocks.otpAbuse.consumeDailyBudget).toHaveBeenCalledWith('sms')
  })

  it('app realm 上下文 → 先过多维限流；admin 上下文不新增限制', async () => {
    const mocks = makeService({ identity: { id: 'identity-1' }, signup: true })

    await mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
      clientContext: { clientType: 'miniapp', realm: 'app', isBrowser: false, declared: true },
      ip: '203.0.113.9',
      deviceId: 'd1_0123456789abcdef0123456789abcdef',
    })

    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'email',
        canonicalIdentifier: 'a@b.c',
        realm: 'app',
        ip: '203.0.113.9',
      }),
    )

    await mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
      clientContext: { clientType: 'admin-web', realm: 'admin', isBrowser: true, declared: false },
    })

    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenLastCalledWith(
      expect.objectContaining({ realm: 'admin' }),
    )
  })
})
