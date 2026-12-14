import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { OtpStrategy } from '../otp.strategy'

/**
 * OTP 登录入口不把 identifier（邮箱 / 手机号）原文写进日志。
 * 判定：日志只允许 `digestLogIdentifier` 的确定性摘要 —— 仍可跨日志关联排障，
 * 但无法从日志还原账号标识。
 */

afterEach(() => {
  vi.restoreAllMocks()
})

describe('otpStrategy：日志脱敏', () => {
  it('validate 日志只含 identifier 摘要', async () => {
    const verifyCode = vi.fn(async () => false)
    const strategy = new OtpStrategy(
      {
        normalizeIdentifier: (_type: string, value: string) => value.trim().toLowerCase(),
      } as never,
      { verifyCode } as never,
      {
        assertVerifyAllowed: vi.fn(async () => undefined),
        recordVerifyFailure: vi.fn(async () => undefined),
        clearVerifyFailures: vi.fn(async () => undefined),
      } as never,
    )
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const identifier = 'alice@example.com'

    await expect(
      strategy.validate(
        {
          headers: {},
          body: { type: 'email' },
          signedCookies: {},
          language: 'zh_CN',
        } as unknown as IWalnutAdminExpressRequest,
        identifier,
        '123456',
      ),
    ).rejects.toBeTruthy()

    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).toContain(digestLogIdentifier(identifier))
    expect(logs).not.toContain(identifier)
    expect(logs).not.toContain('alice')
  })
})
