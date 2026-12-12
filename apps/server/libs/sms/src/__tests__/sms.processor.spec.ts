import { Logger } from '@nestjs/common'
import { digestLogIdentifier } from '@walnut-server/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppSmsProcessor } from '../sms.processor'

/**
 * 短信验证码投递成功日志不落手机号原文。
 * 判据：手机号只留 `digestLogIdentifier` 摘要（仍可按同一号码跨日志关联排障）。
 */

const PHONE = '13800000000'

function createProcessor() {
  const aliyunSmsService = {
    sendVerificationCode: vi.fn(async () => ({ success: true, BizId: 'biz-1' })),
  }
  const cacheVerifyCodeService = {
    setAliyunSmsBizIdForVisitorCache: vi.fn(async () => undefined),
    setAliyunSmsBizIdForAuthUserCache: vi.fn(async () => undefined),
  }

  return {
    processor: new AppSmsProcessor(aliyunSmsService as never, cacheVerifyCodeService as never),
    aliyunSmsService,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('appSmsProcessor：日志脱敏', () => {
  it('发送成功日志只含手机号摘要', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const { processor } = createProcessor()

    const result = await processor.JobSendVerifyCodeTextMessage({
      id: 'job-1',
      data: { phoneNumber: PHONE, verifyCode: '654321', expireSeconds: 300 },
    } as never)

    expect(result).toBe(true)

    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).toContain(digestLogIdentifier(PHONE))
    expect(logs).not.toContain(PHONE)
  })
})
