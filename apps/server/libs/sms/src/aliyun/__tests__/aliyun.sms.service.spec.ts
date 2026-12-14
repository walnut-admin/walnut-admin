import { Logger } from '@nestjs/common'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AliyunSmsService } from '../aliyun.sms.service'

/**
 * S3 复验：阿里云短信客户端在 info/debug/error/warn 多级日志里直接插值手机号。
 * 手机号是可直接联系到人的 PII；日志面只允许 digest（长度 + sha256 前缀）。
 */

const PHONE = '13800000000'

type SendMock = ReturnType<typeof vi.fn>
type VerifyMock = ReturnType<typeof vi.fn>

function createService() {
  const service = new AliyunSmsService({ get: vi.fn(() => 'test-value') } as never)

  const client = {
    sendSmsVerifyCodeWithOptions: vi.fn(async () => ({
      body: { code: 'OK', message: 'OK', model: { bizId: 'biz-1', outId: 'out-1' } },
    })) as SendMock,
    checkSmsVerifyCodeWithOptions: vi.fn(async () => ({
      body: { code: 'OK', model: { verifyResult: 'PASS' } },
    })) as VerifyMock,
  }

  ;(service as unknown as { client: unknown }).client = client

  return { service, client }
}

function loggerLines(calls: unknown[][]): string {
  return calls
    .flat()
    .map((arg) => String(arg))
    .join('\n')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('aliyun sms 日志：手机号只留摘要', () => {
  it('sendVerificationCode 的成功与失败路径都不含手机号原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const { service, client } = createService()

    await service.sendVerificationCode({ phoneNumber: PHONE, templateCode: 'SIGN_IN_OR_SIGN_UP' })

    expect(loggerLines(logSpy.mock.calls)).not.toContain(PHONE)
    expect(loggerLines(logSpy.mock.calls)).toContain(digestLogIdentifier(PHONE))

    client.sendSmsVerifyCodeWithOptions.mockRejectedValueOnce(new Error('upstream boom'))

    await expect(
      service.sendVerificationCode({ phoneNumber: PHONE, templateCode: 'SIGN_IN_OR_SIGN_UP' }),
    ).rejects.toThrow()

    expect(loggerLines(errorSpy.mock.calls)).not.toContain(PHONE)
    expect(loggerLines(errorSpy.mock.calls)).toContain(digestLogIdentifier(PHONE))
  })

  it('verifyCode 的成功与失败路径都不含手机号原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service, client } = createService()

    await service.verifyCode({ phoneNumber: PHONE, code: '123456' })

    expect(loggerLines(logSpy.mock.calls)).not.toContain(PHONE)
    expect(loggerLines(logSpy.mock.calls)).toContain(digestLogIdentifier(PHONE))

    client.checkSmsVerifyCodeWithOptions.mockResolvedValueOnce({
      body: { code: 'OK', model: { verifyResult: 'FAIL' } },
    })

    await service.verifyCode({ phoneNumber: PHONE, code: '123456' })

    expect(loggerLines(warnSpy.mock.calls)).not.toContain(PHONE)
    expect(loggerLines(warnSpy.mock.calls)).toContain(digestLogIdentifier(PHONE))
  })
})
