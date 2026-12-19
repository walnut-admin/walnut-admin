import { describe, expect, it, vi } from 'vitest'
import { SysUserIdentityService } from '../user_identity.service'

/**
 * `/check` 防枚举 + 计时侧信道：
 * - 新值路径：闸门 → DB 查重 → sendVerifyCode（真实发码 + 通道缓存写/清）；
 * - 抑制路径（已绑定 / 已被占用）：不发真实验证码，但执行同形 Redis 缓存往返
 *   （email：删同 scope 码键 + 清失败计数；sms：清失败计数），并保持相同响应壳；
 * - 闸门先于存在性判断，关闭/限流时两条路径都在 DB/缓存之前失败。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const EMAIL = 'timing@example.com'
const PHONE = '13800000000'

function createService(
  options: {
    existingOwn?: boolean
    valueExists?: boolean
    otpType?: 'email' | 'sms'
    gateError?: unknown
  } = {},
) {
  const findByUserIdTypeAndPurpose = vi.fn(async () =>
    options.existingOwn === true ? { id: 'identity-1' } : null,
  )
  const checkValueExists = vi.fn(async () => options.valueExists === true)
  const assertIdentitySendAllowed = vi.fn(async () => {
    if (options.gateError !== undefined) throw options.gateError
  })
  const sendVerifyCode = vi.fn(async () => true)
  const delVerifyCodeForAuthUserCache = vi.fn(async () => undefined)
  const clearVerifyCodeFailures = vi.fn(async () => undefined)

  const service = new SysUserIdentityService(
    {} as never,
    {
      normalizeLoginValue: (_type: string, value: string) => value.trim().toLowerCase(),
      getOtpType: () => options.otpType ?? 'email',
      checkValueExists,
    } as never,
    { findByUserIdTypeAndPurpose } as never,
    {} as never,
    {} as never,
    {} as never,
    { assertIdentitySendAllowed, sendVerifyCode } as never,
    { delVerifyCodeForAuthUserCache, clearVerifyCodeFailures } as never,
  )

  return {
    service,
    findByUserIdTypeAndPurpose,
    checkValueExists,
    assertIdentitySendAllowed,
    sendVerifyCode,
    delVerifyCodeForAuthUserCache,
    clearVerifyCodeFailures,
  }
}

describe('identity check：防枚举 + 抑制路径同形缓存工作', () => {
  it('新值（email）：过闸门后发码，不做抑制路径的额外清理', async () => {
    const rig = createService()

    const result = await rig.service.check(
      USER_ID,
      'emailAddress',
      'login',
      { identifier: `  ${EMAIL}` },
      'zh_CN',
      { ip: '10.0.0.1', deviceId: 'device-1', realm: 'admin' },
    )

    expect(result).toEqual({ codeSent: true })
    expect(rig.assertIdentitySendAllowed).toHaveBeenCalledExactlyOnceWith('email', EMAIL, {
      ip: '10.0.0.1',
      deviceId: 'device-1',
      realm: 'admin',
    })
    expect(rig.sendVerifyCode).toHaveBeenCalledExactlyOnceWith(
      'email',
      EMAIL,
      'zh_CN',
      USER_ID,
      'identity:login',
    )
    expect(rig.delVerifyCodeForAuthUserCache).not.toHaveBeenCalled()
    expect(rig.clearVerifyCodeFailures).not.toHaveBeenCalled()
  })

  it('已绑定（email）：不发真实验证码，但执行同形缓存往返（del code + clear failures）', async () => {
    const rig = createService({ existingOwn: true })

    const result = await rig.service.check(
      USER_ID,
      'emailAddress',
      'login',
      { identifier: EMAIL },
      'zh_CN',
    )

    expect(result).toEqual({ codeSent: false, suppressedReason: 'identityAlreadyBound' })
    expect(rig.assertIdentitySendAllowed).toHaveBeenCalledOnce()
    expect(rig.sendVerifyCode).not.toHaveBeenCalled()
    expect(rig.delVerifyCodeForAuthUserCache).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      EMAIL,
      'identity:login',
    )
    expect(rig.clearVerifyCodeFailures).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      EMAIL,
      'identity:login',
    )
    expect(rig.delVerifyCodeForAuthUserCache.mock.invocationCallOrder[0]).toBeLessThan(
      rig.clearVerifyCodeFailures.mock.invocationCallOrder[0]!,
    )
  })

  it('已被他人占用（email）：与已绑定同一抑制路径/缓存往返，不泄露归属', async () => {
    const rig = createService({ valueExists: true })

    const result = await rig.service.check(
      USER_ID,
      'emailAddress',
      'login',
      { identifier: EMAIL },
      'zh_CN',
    )

    expect(result).toEqual({ codeSent: false, suppressedReason: 'identityAlreadyUsed' })
    expect(rig.sendVerifyCode).not.toHaveBeenCalled()
    expect(rig.delVerifyCodeForAuthUserCache).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      EMAIL,
      'identity:login',
    )
    expect(rig.clearVerifyCodeFailures).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      EMAIL,
      'identity:login',
    )
  })

  it('抑制路径（sms）：只清失败计数，不触碰 code 键', async () => {
    const rig = createService({ existingOwn: true, otpType: 'sms' })

    const result = await rig.service.check(
      USER_ID,
      'phoneNumber',
      'login',
      { identifier: PHONE },
      'zh_CN',
    )

    expect(result.codeSent).toBe(false)
    expect(rig.sendVerifyCode).not.toHaveBeenCalled()
    expect(rig.delVerifyCodeForAuthUserCache).not.toHaveBeenCalled()
    expect(rig.clearVerifyCodeFailures).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      PHONE,
      'identity:login',
    )
  })

  it('闸门先于存在性判断：限流/关闭直接失败，不查 DB、不发码、不做抑制缓存工作', async () => {
    const gateError = new Error('cooldown')
    const rig = createService({ gateError })

    await expect(
      rig.service.check(USER_ID, 'emailAddress', 'login', { identifier: EMAIL }, 'zh_CN'),
    ).rejects.toBe(gateError)

    expect(rig.findByUserIdTypeAndPurpose).not.toHaveBeenCalled()
    expect(rig.checkValueExists).not.toHaveBeenCalled()
    expect(rig.sendVerifyCode).not.toHaveBeenCalled()
    expect(rig.delVerifyCodeForAuthUserCache).not.toHaveBeenCalled()
    expect(rig.clearVerifyCodeFailures).not.toHaveBeenCalled()
  })
})
