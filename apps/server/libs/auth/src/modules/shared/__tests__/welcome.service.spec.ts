import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { digestLogIdentifier } from '../log-privacy'
import { SharedWelcomeService } from '../welcome/welcome.service'

/**
 * P3（安全复审，2026-12-11）：欢迎消息日志不落邮箱/手机号原文。
 */

afterEach(() => {
  vi.restoreAllMocks()
})

describe('sharedWelcomeService：P3 日志脱敏', () => {
  it('邮件成功日志只打标识摘要，不打原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const sendWelcomeEmail = vi.fn(async () => true)
    const service = new SharedWelcomeService({ sendWelcomeEmail } as never)
    const email = 'alice@example.com'

    await service.sendWelcomeByType('email', email, 'zh_CN')

    expect(sendWelcomeEmail).toHaveBeenCalledExactlyOnceWith(email, 'zh_CN')
    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).not.toContain(email)
    expect(logs).not.toContain('alice')
    expect(logs).toContain(digestLogIdentifier(email))
  })

  it('短信下线告警只打标识摘要，不打手机号原文', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn')
    const service = new SharedWelcomeService({ sendWelcomeEmail: vi.fn() } as never)
    const phone = '13800000000'

    await service.sendWelcomeByType('sms', phone, 'zh_CN')

    const logs = warnSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).not.toContain(phone)
    expect(logs).toContain(digestLogIdentifier(phone))
  })
})
