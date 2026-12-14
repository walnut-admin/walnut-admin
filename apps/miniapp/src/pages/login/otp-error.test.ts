import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { toMiniAppOtpError } from '@/api/otp'
import { MiniAppHttpError } from '@/http/http-client'
import { describeOtpError } from './otp-error'

function translateWithKeys(keys: string[]): (key: string, fallback: string) => string {
  return (key, fallback) => {
    keys.push(key)
    return fallback
  }
}

describe('describeOtpError（错误码 → 页面文案）', () => {
  it.each([
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
      key: 'miniapp.auth.otp.realmConflict',
      contains: '另一账号域',
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED,
      key: 'miniapp.auth.otp.rateLimited',
      contains: '频繁',
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      key: 'miniapp.auth.otp.channelDisabled',
      contains: '未开通',
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      key: 'miniapp.auth.otp.invalidIdentifier',
      contains: '格式不正确',
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.BAD_REQUEST,
      key: 'miniapp.auth.otp.invalidCode',
      contains: '验证码错误',
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED,
      key: 'miniapp.auth.otp.signupBanned',
      contains: '未开放新账号注册',
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED,
      key: 'miniapp.auth.otp.accountBanned',
      contains: '禁止登录',
    },
  ])('$httpCode ⇒ $key', (item) => {
    const keys: string[] = []
    const error = toMiniAppOtpError(new MiniAppHttpError(item.httpCode, 'server message'))

    const copy = describeOtpError(error, translateWithKeys(keys))

    expect(keys).toEqual([item.key])
    expect(copy.message).toContain(item.contains)
    expect(copy.message).not.toBe('server message')
  })

  it('40137 文案明确提示换对应端 / 联系管理员', () => {
    const t = translateWithKeys([])
    const copy = describeOtpError(
      toMiniAppOtpError(
        new MiniAppHttpError(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
          'conflict',
        ),
      ),
      t,
    )

    expect(copy.message).toContain('对应客户端')
    expect(copy.message).toContain('管理员')
  })

  it('50301 与 50302 的文案可区分（通道关闭 vs 暂不可用）', () => {
    const t = translateWithKeys([])
    const disabled = describeOtpError(
      toMiniAppOtpError(
        new MiniAppHttpError(
          WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
          'down',
        ),
      ),
      t,
    )
    const unavailable = describeOtpError(
      toMiniAppOtpError(
        new MiniAppHttpError(
          WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN,
          'down',
        ),
      ),
      t,
    )

    expect(disabled.message).toContain('未开通')
    expect(unavailable.message).toContain('稍后再试')
    expect(disabled.message).not.toBe(unavailable.message)
  })

  it('未知错误透出传输层 message（不伪造文案）', () => {
    const error = toMiniAppOtpError(new Error('network down'))
    expect(describeOtpError(error, translateWithKeys([]))).toEqual({ message: 'network down' })
  })
})
