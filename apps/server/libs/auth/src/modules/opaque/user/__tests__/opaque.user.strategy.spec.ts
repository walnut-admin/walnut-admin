import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { digestLogIdentifier } from '../../../shared/log-privacy'
import { AuthOpaqueUserStrategy } from '../opaque.user.strategy'

/**
 * OPAQUE 登录入口不把 userName / finish 原文写进日志。
 * finish 是 OPAQUE 协议产物（口令证明），此前被整串 logger.log —— 既泄露账号
 * 标识也泄露协议材料。现在只允许 userName 摘要 + finish 长度。
 */

afterEach(() => {
  vi.restoreAllMocks()
})

describe('authOpaqueUserStrategy：P3 日志脱敏', () => {
  it('validate 日志只含 userName 摘要与 finish 长度', async () => {
    const validateOpaqueUser = vi.fn(async () => ({ userId: 'user-1' }))
    const strategy = new AuthOpaqueUserStrategy({ validateOpaqueUser } as never)
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const userName = 'alice@example.com'
    const finish = 'opaque-finish-proof-material'

    await expect(
      strategy.validate(
        {
          signedCookies: {},
          headers: {},
          realIp: '203.0.113.7',
        } as unknown as IWalnutAdminExpressRequest,
        userName,
        finish,
      ),
    ).resolves.toEqual({ userId: 'user-1' })

    expect(validateOpaqueUser).toHaveBeenCalledExactlyOnceWith(
      userName,
      finish,
      '',
      'admin-web',
      '203.0.113.7',
      ['admin'],
    )

    const logs = logSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')
    expect(logs).not.toContain(userName)
    expect(logs).not.toContain(finish)
    expect(logs).toContain(digestLogIdentifier(userName))
    expect(logs).toContain(`finishLen=${finish.length}`)
  })
})
