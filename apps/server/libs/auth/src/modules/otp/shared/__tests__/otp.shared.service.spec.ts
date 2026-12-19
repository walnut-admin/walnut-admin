import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { digestLogIdentifier } from '../../../shared/log-privacy'
import { OtpSharedService } from '../otp.shared.service'

/**
 * OTP 验证码安全闭环。
 * 判据：
 * 1. 验证码**永不进日志**（任何级别）；起 identifier（邮箱/手机号）
 * 也只打摘要，不打原文；
 * 2. 邮件通道走原子消费（`consumeVerifyCode`：比对 + 失败计数 + 命中即删）；
 * 3. 短信通道带 bizId 与失败计数（阿里云码无法本地比对，语义由计数 + 一次性 bizId 兜住）；
 * 4. 缓存键带 purpose（登录 / 身份绑定 / 敏感操作不共用码）；
 * 5. removeVerifyCode 覆盖 visitor + user 两种作用域。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const IDENTIFIER = 'alice@example.com'
const TTL = 300

function makeService(options: { aliyunPass?: boolean; sendEnabled?: boolean } = {}) {
  const setVerifyCodeForAuthUserCache = vi.fn(
    async (_userId: string, _identifier: string, _code: number, _ttl: number, _purpose: string) =>
      undefined,
  )
  const setVerifyCodeForVisitorCache = vi.fn(async () => undefined)
  const consumeVerifyCode = vi.fn(async () => true)
  const getAliyunSmsBizIdForAuthUserCache = vi.fn(async () => 'biz-1')
  const getAliyunSmsBizIdForVisitorCache = vi.fn(async () => 'biz-1')
  const delAliyunSmsBizIdForAuthUserCache = vi.fn(async () => undefined)
  const delAliyunSmsBizIdForVisitorCache = vi.fn(async () => undefined)
  const getVerifyCodeFailures = vi.fn(async () => 0)
  const recordVerifyCodeFailure = vi.fn(async () => 'ok')
  const clearVerifyCodeFailures = vi.fn(async () => undefined)
  const clearVerifyCodesForIdentifier = vi.fn(async () => undefined)
  const getSendEnabled = vi.fn(async () => options.sendEnabled ?? true)
  const assertSendAllowed = vi.fn(async () => undefined)
  const consumeDailyBudget = vi.fn(async () => undefined)

  const service = new OtpSharedService(
    { sendVerifyCodeEmail: vi.fn(async () => true) } as never,
    { sendVerifyCodeTextMessage: vi.fn(async () => true) } as never,
    {
      getVerifyFigure: async () => 6,
      getVerifyTtl: async () => TTL,
      getSendEnabled,
    } as never,
    {
      setVerifyCodeForAuthUserCache,
      setVerifyCodeForVisitorCache,
      consumeVerifyCode,
      getAliyunSmsBizIdForAuthUserCache,
      getAliyunSmsBizIdForVisitorCache,
      delAliyunSmsBizIdForAuthUserCache,
      delAliyunSmsBizIdForVisitorCache,
      getVerifyCodeFailures,
      recordVerifyCodeFailure,
      clearVerifyCodeFailures,
      clearVerifyCodesForIdentifier,
    } as never,
    {
      verifyCode: vi.fn(async () => ({
        success: options.aliyunPass ?? true,
        VerifyResult: options.aliyunPass === false ? 'FAIL' : 'PASS',
      })),
    } as never,
    { assertSendAllowed, consumeDailyBudget } as never,
  )

  return {
    service,
    setVerifyCodeForAuthUserCache,
    setVerifyCodeForVisitorCache,
    consumeVerifyCode,
    getVerifyCodeFailures,
    recordVerifyCodeFailure,
    clearVerifyCodeFailures,
    clearVerifyCodesForIdentifier,
    delAliyunSmsBizIdForAuthUserCache,
    delAliyunSmsBizIdForVisitorCache,
    getSendEnabled,
    assertSendAllowed,
    consumeDailyBudget,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('otpSharedService.sendVerifyCode：日志与 purpose', () => {
  it('邮件通道：码写入 user+purpose 作用域，日志不含验证码（never-log-otp）', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const debugSpy = vi.spyOn(Logger.prototype, 'debug')
    const mocks = makeService()

    await mocks.service.sendVerifyCode('email', IDENTIFIER, 'zh_CN', USER_ID, 'identity:security')

    const call = mocks.setVerifyCodeForAuthUserCache.mock.calls[0]
    expect(call?.slice(0, 2)).toEqual([USER_ID, IDENTIFIER])
    const code = call?.[2] as number
    expect(String(code)).toMatch(/^\d{6}$/)
    expect(call?.slice(3)).toEqual([TTL, 'identity:security'])

    const allLogs = [...logSpy.mock.calls, ...debugSpy.mock.calls]
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(allLogs).not.toContain(String(code))
    // identifier 原文不得进日志；只允许摘要
    expect(allLogs).not.toContain(IDENTIFIER)
    expect(allLogs).toContain(digestLogIdentifier(IDENTIFIER))
  })

  it('p3：send / verify / 锁定日志都不落 identifier 原文（邮箱与手机号）', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const warnSpy = vi.spyOn(Logger.prototype, 'warn')
    const mocks = makeService()
    const phone = '13800000000'

    await mocks.service.sendVerifyCode('email', IDENTIFIER, 'zh_CN', USER_ID, 'identity:security')
    await mocks.service.verifyCode('email', IDENTIFIER, '654321', USER_ID, 'identity:security')
    await mocks.service.sendVerifyCode('sms', phone, 'zh_CN', USER_ID, 'identity:login')
    mocks.getVerifyCodeFailures.mockResolvedValueOnce(5)
    await mocks.service.verifyCode('sms', phone, '000000', USER_ID, 'identity:login')

    const allLogs = [...logSpy.mock.calls, ...warnSpy.mock.calls]
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(allLogs).not.toContain(IDENTIFIER)
    expect(allLogs).not.toContain(phone)
    expect(allLogs).toContain(digestLogIdentifier(IDENTIFIER))
    expect(allLogs).toContain(digestLogIdentifier(phone))
  })

  it('短信通道：本地不落码，userId/purpose 随 job 传给 processor', async () => {
    const sendVerifyCodeTextMessage = vi.fn(
      async (
        _phoneNumber: string,
        _verifyCode: number,
        _expireSeconds: number,
        _lang: string,
        _meta: { userId?: string; purpose?: string },
      ) => true,
    )
    const service = new OtpSharedService(
      { sendVerifyCodeEmail: vi.fn() } as never,
      { sendVerifyCodeTextMessage } as never,
      {
        getVerifyFigure: async () => 6,
        getVerifyTtl: async () => TTL,
      } as never,
      { setVerifyCodeForAuthUserCache: vi.fn(), clearVerifyCodeFailures: vi.fn() } as never,
      { verifyCode: vi.fn() } as never,
      { assertSendAllowed: vi.fn(), consumeDailyBudget: vi.fn() } as never,
    )

    await service.sendVerifyCode('sms', '13800000000', 'zh_CN', USER_ID, 'identity:login')

    const call = sendVerifyCodeTextMessage.mock.calls[0]
    expect(call?.slice(0, 1)).toEqual(['13800000000'])
    expect(String(call?.[1])).toMatch(/^\d{6}$/)
    expect(call?.slice(2)).toEqual([TTL, 'zh_CN', { userId: USER_ID, purpose: 'identity:login' }])
  })
})

describe('otpSharedService.verifyCode：原子消费与锁定', () => {
  it('邮件通道：委托给原子 consume（purpose + 最大尝试次数）', async () => {
    const mocks = makeService()

    await expect(
      mocks.service.verifyCode('email', IDENTIFIER, '654321', USER_ID, 'identity:login'),
    ).resolves.toBe(true)

    expect(mocks.consumeVerifyCode).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      IDENTIFIER,
      '654321',
      TTL,
      'identity:login',
      5,
    )
  })

  it('短信通道：bizId 一次性 + 成功清失败计数', async () => {
    const mocks = makeService({ aliyunPass: true })

    await expect(
      mocks.service.verifyCode('sms', IDENTIFIER, '654321', USER_ID, 'identity:security'),
    ).resolves.toBe(true)

    expect(mocks.getVerifyCodeFailures).toHaveBeenCalledOnce()
    expect(mocks.clearVerifyCodeFailures).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      IDENTIFIER,
      'identity:security',
    )
  })

  it('短信通道失败：记录失败计数（达到上限即锁定）', async () => {
    const mocks = makeService({ aliyunPass: false })

    await expect(
      mocks.service.verifyCode('sms', IDENTIFIER, '000000', USER_ID, 'identity:security'),
    ).resolves.toBe(false)

    expect(mocks.recordVerifyCodeFailure).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      IDENTIFIER,
      TTL,
      'identity:security',
      5,
    )
  })

  it('失败次数已达上限 → 直接 false，不再打供应商接口', async () => {
    const mocks = makeService()
    mocks.getVerifyCodeFailures.mockResolvedValueOnce(5)

    await expect(
      mocks.service.verifyCode('sms', IDENTIFIER, '000000', USER_ID, 'identity:security'),
    ).resolves.toBe(false)

    expect(mocks.recordVerifyCodeFailure).not.toHaveBeenCalled()
  })
})

/**
 * Auth 内核审计（OTP 锁定）：OTP 锁定与短信 bizId 的两处语义错误。
 * 1) 重新发码 = 新的一次挑战，旧失败计数必须清零（否则上一枚码的 5 次失败会
 *    直接把新码也锁在 `attempts>=max` 分支）；
 * 2) 短信 bizId 不是「每请求一次性」：错一次码后正确码仍应可验。只有成功或
 *    达到重试上限才消费 bizId。
 */
describe('otpSharedService：发新码清失败计数 + SMS bizId 保留到上限', () => {
  it('邮件发码成功后清旧失败计数（新挑战不受上一枚码的锁定影响）', async () => {
    const mocks = makeService()

    await mocks.service.sendVerifyCode('email', IDENTIFIER, 'zh_CN', USER_ID, 'identity:security')

    expect(mocks.clearVerifyCodeFailures).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      IDENTIFIER,
      'identity:security',
    )
  })

  it('短信发码成功后同样清旧失败计数', async () => {
    const mocks = makeService()

    await mocks.service.sendVerifyCode('sms', IDENTIFIER, 'zh_CN', USER_ID, 'login')

    expect(mocks.clearVerifyCodeFailures).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      IDENTIFIER,
      'login',
    )
  })

  it('短信错码一次：保留 bizId（正确码仍可在上限内重试）', async () => {
    const mocks = makeService({ aliyunPass: false })

    await expect(
      mocks.service.verifyCode('sms', IDENTIFIER, '000000', USER_ID, 'login'),
    ).resolves.toBe(false)

    expect(mocks.recordVerifyCodeFailure).toHaveBeenCalledOnce()
    expect(mocks.delAliyunSmsBizIdForAuthUserCache).not.toHaveBeenCalled()
  })

  it('短信错码达到上限（locked）：才消费 bizId', async () => {
    const mocks = makeService({ aliyunPass: false })
    mocks.recordVerifyCodeFailure.mockResolvedValueOnce('locked')

    await expect(
      mocks.service.verifyCode('sms', IDENTIFIER, '000000', USER_ID, 'login'),
    ).resolves.toBe(false)

    expect(mocks.delAliyunSmsBizIdForAuthUserCache).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      IDENTIFIER,
      'login',
    )
  })
})

describe('otpSharedService.removeVerifyCode：作用域覆盖', () => {
  it('同时清 visitor 与 user 作用域（全部 purpose）', async () => {
    const mocks = makeService()

    await mocks.service.removeVerifyCode(IDENTIFIER, USER_ID)

    expect(mocks.clearVerifyCodesForIdentifier).toHaveBeenCalledExactlyOnceWith(IDENTIFIER, USER_ID)
  })
})

describe('otpSharedService.assertIdentitySendAllowed：身份自助发码闸门', () => {
  it('通道 sendEnable=0 → 50301（受控关闭），不进入滥用/预算/真正发码', async () => {
    const mocks = makeService({ sendEnabled: false })

    await expect(
      mocks.service.assertIdentitySendAllowed('email', IDENTIFIER, {
        ip: '203.0.113.9',
        deviceId: 'd1_dev',
        realm: 'admin',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)

    expect(mocks.assertSendAllowed).not.toHaveBeenCalled()
    expect(mocks.consumeDailyBudget).not.toHaveBeenCalled()
  })

  it('通道开启 → 先多维限流（规范化标识）再扣日预算', async () => {
    const mocks = makeService()

    await mocks.service.assertIdentitySendAllowed('email', '  ALICE@Example.com  ', {
      ip: '203.0.113.9',
      deviceId: 'd1_dev',
      realm: 'app',
    })

    expect(mocks.assertSendAllowed).toHaveBeenCalledExactlyOnceWith({
      type: 'email',
      canonicalIdentifier: IDENTIFIER,
      realm: 'app',
      ip: '203.0.113.9',
      deviceId: 'd1_dev',
    })
    expect(mocks.consumeDailyBudget).toHaveBeenCalledExactlyOnceWith('email')
  })

  it('多维限流拒绝（42901）→ 不扣日预算', async () => {
    const mocks = makeService()
    mocks.assertSendAllowed.mockRejectedValueOnce(new Error('rate-limited'))

    await expect(
      mocks.service.assertIdentitySendAllowed('sms', '13800000000', { ip: '203.0.113.9' }),
    ).rejects.toThrow('rate-limited')

    expect(mocks.consumeDailyBudget).not.toHaveBeenCalled()
  })
})
