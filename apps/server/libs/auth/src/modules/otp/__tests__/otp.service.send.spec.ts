import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { OtpService } from '../otp.service'

/**
 * OTP 发送前的注册校验。
 * 判据：
 * - 登录身份存在 → 照常发码（不做账号状态泄露；状态判断留在 verify）；
 * - 身份不存在且 `newUserSignup=false` → 静默 no-op（返回 true、不发码），
 * 不把「该地址能否注册」变成匿名端点上的可枚举信号；
 * - 身份不存在但允许注册 → 照常发码（新用户首次登录）。
 */

function makeService(options: { identity: unknown; signup: boolean }) {
  const otpShared = { sendVerifyCode: vi.fn(async () => true) }
  const settingService = { getNewUserSignup: vi.fn(async () => options.signup) }
  const identityShared = { generateValueHash: vi.fn((value: string) => `hash:${value}`) }
  const identityRepo = { findByValueHash: vi.fn(async () => options.identity) }

  const service = new OtpService(
    {} as never,
    {} as never,
    {} as never,
    identityRepo as never,
    identityShared as never,
    {} as never,
    settingService as never,
    {} as never,
    otpShared as never,
    new AuthPolicyService(),
  )

  return { service, otpShared, settingService, identityRepo, identityShared }
}

describe('otpService.sendVerifyCode：发送前注册校验', () => {
  it('身份存在 → 照常发码（发送前不判断账号状态）', async () => {
    const mocks = makeService({ identity: { id: 'identity-1' }, signup: false })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')
    expect(mocks.settingService.getNewUserSignup).not.toHaveBeenCalled()
  })

  it('身份不存在且 newUserSignup=false → 静默 no-op（返回 true、不发码）', async () => {
    const mocks = makeService({ identity: null, signup: false })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    expect(mocks.identityRepo.findByValueHash).toHaveBeenCalledWith(
      'emailAddress',
      'login',
      'hash:a@b.c',
    )
  })

  it('身份不存在但允许注册 → 照常发码（新用户首次登录）', async () => {
    const mocks = makeService({ identity: null, signup: true })

    await expect(mocks.service.sendVerifyCode('sms', '13800000000', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('sms', '13800000000', 'zh_CN')
  })
})
