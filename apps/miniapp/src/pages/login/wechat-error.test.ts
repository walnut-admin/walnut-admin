import type { WechatAuthErrorCode } from '@/api/wechat'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { MiniAppWechatError, toMiniAppWechatError } from '@/api/wechat'
import { MiniAppHttpError } from '@/http/http-client'
import { describeWechatError } from './wechat-error'

function translateWithKeys(keys: string[]): (key: string, fallback: string) => string {
  return (key, fallback) => {
    keys.push(key)
    return fallback
  }
}

describe('describeWechatError（40131-40136 的文案与动作）', () => {
  const cases: Array<{
    httpCode: number
    code: WechatAuthErrorCode
    key: string
    clearBindTicket: boolean
    suggestPhoneStep: boolean
  }> = [
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_CODE_INVALID,
      code: 'WECHAT_CODE_INVALID',
      key: 'miniapp.auth.wechatCodeInvalid',
      clearBindTicket: true,
      suggestPhoneStep: false,
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED,
      code: 'WECHAT_UPSTREAM_REJECTED',
      key: 'miniapp.auth.wechatUpstreamRejected',
      clearBindTicket: false,
      suggestPhoneStep: false,
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT,
      code: 'WECHAT_BINDING_CONFLICT',
      key: 'miniapp.auth.wechatBindingConflict',
      clearBindTicket: true,
      suggestPhoneStep: false,
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_PHONE_REQUIRED,
      code: 'WECHAT_PHONE_REQUIRED',
      key: 'miniapp.auth.wechatPhoneRequired',
      clearBindTicket: false,
      suggestPhoneStep: false,
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID,
      code: 'WECHAT_BIND_TICKET_INVALID',
      key: 'miniapp.auth.wechatBindTicketInvalid',
      clearBindTicket: true,
      suggestPhoneStep: false,
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_REALM_CONFLICT,
      code: 'WECHAT_REALM_CONFLICT',
      key: 'miniapp.auth.wechatRealmConflict',
      clearBindTicket: false,
      suggestPhoneStep: false,
    },
    {
      httpCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH,
      code: 'DUPLICATE_SIGN_IN',
      key: 'miniapp.auth.duplicateSignIn',
      clearBindTicket: false,
      suggestPhoneStep: false,
    },
  ]

  it.each(cases)('$httpCode ⇒ $code 的文案键与动作', (item) => {
    const keys: string[] = []
    const error = toMiniAppWechatError(new MiniAppHttpError(item.httpCode, 'server message'))

    const copy = describeWechatError(error, translateWithKeys(keys))

    expect(error.code).toBe(item.code)
    expect(keys).toEqual([item.key])
    expect(copy).toEqual({
      message: expect.any(String),
      clearBindTicket: item.clearBindTicket,
      suggestPhoneStep: item.suggestPhoneStep,
    })
    expect(copy.message.length).toBeGreaterThan(0)
    expect(copy.message).not.toBe('server message')
  })

  it('40131 / 40135 的文案提示「重新点击微信登录」', () => {
    const keys: string[] = []
    const t = translateWithKeys(keys)

    expect(
      describeWechatError(new MiniAppWechatError('WECHAT_CODE_INVALID', ''), t).message,
    ).toContain('重新点击')
    expect(
      describeWechatError(new MiniAppWechatError('WECHAT_BIND_TICKET_INVALID', ''), t).message,
    ).toContain('重新点击')
  })

  it('40133 / 40136 提示冲突与人工处理，不自动重试', () => {
    const t = translateWithKeys([])

    expect(
      describeWechatError(new MiniAppWechatError('WECHAT_BINDING_CONFLICT', ''), t).message,
    ).toContain('联系客服')
    expect(
      describeWechatError(new MiniAppWechatError('WECHAT_REALM_CONFLICT', ''), t).message,
    ).toContain('管理端')
  })

  it('微信组件错误（拒绝 / 额度 / 失败）有独立文案', () => {
    const keys: string[] = []
    const t = translateWithKeys(keys)

    expect(describeWechatError(new MiniAppWechatError('WX_PHONE_DENIED', ''), t)).toMatchObject({
      message: expect.stringContaining('取消'),
      suggestPhoneStep: true,
    })
    expect(
      describeWechatError(new MiniAppWechatError('WX_PHONE_QUOTA_EXHAUSTED', ''), t).message,
    ).toContain('额度')
    expect(describeWechatError(new MiniAppWechatError('WX_PHONE_FAILED', ''), t)).toMatchObject({
      message: expect.stringContaining('重试'),
      suggestPhoneStep: true,
    })
  })

  it('unknown 直接透出传输层 message（不伪造文案）', () => {
    const copy = describeWechatError(
      new MiniAppWechatError('UNKNOWN', 'network down'),
      translateWithKeys([]),
    )

    expect(copy).toEqual({
      message: 'network down',
      clearBindTicket: false,
      suggestPhoneStep: false,
    })
  })
})
