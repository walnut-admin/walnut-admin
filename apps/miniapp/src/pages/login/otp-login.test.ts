import type { IWalnutAdminAppAuthCapabilities } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  canSendOtpCode,
  canSubmitOtpCode,
  isLoginAgreementKind,
  LOGIN_AGREEMENT_URLS,
  nextOtpChannel,
  resolveInitialOtpChannel,
  resolveLoginAgreementUrl,
  resolveLoginAgreementUrls,
  resolveOtpChannels,
  tickCountdown,
} from './otp-login'

const CAPABILITIES: IWalnutAdminAppAuthCapabilities = {
  password: { enabled: false },
  otp: {
    sms: { enabled: true, sendEnabled: true, configured: true },
    email: { enabled: true, sendEnabled: true, configured: true },
  },
  wechat: { enabled: false, legacy: true },
}

describe('resolveOtpChannels / tab 可用性', () => {
  it('capabilities 未知 ⇒ fail-open：两 tab 都可用', () => {
    expect(resolveOtpChannels(null).map((item) => [item.type, item.selectable])).toEqual([
      ['sms', true],
      ['email', true],
    ])
  })

  it('enabled && sendEnabled 才可点；只开一个时另一个禁用', () => {
    const channels = resolveOtpChannels({
      ...CAPABILITIES,
      otp: {
        sms: { enabled: true, sendEnabled: false, configured: true },
        email: { enabled: true, sendEnabled: true, configured: false },
      },
    })

    expect(channels).toEqual([
      {
        type: 'sms',
        selectable: false,
        enabled: true,
        sendEnabled: false,
        configured: true,
      },
      {
        type: 'email',
        selectable: true,
        enabled: true,
        sendEnabled: true,
        configured: false,
      },
    ])
  })

  it('初始通道取第一个可用；全关时 null', () => {
    expect(resolveInitialOtpChannel(CAPABILITIES)).toBe('sms')
    expect(
      resolveInitialOtpChannel({
        ...CAPABILITIES,
        otp: {
          sms: { enabled: false, sendEnabled: false, configured: false },
          email: { enabled: true, sendEnabled: true, configured: true },
        },
      }),
    ).toBe('email')
    expect(
      resolveInitialOtpChannel({
        ...CAPABILITIES,
        otp: {
          sms: { enabled: false, sendEnabled: false, configured: false },
          email: { enabled: false, sendEnabled: false, configured: false },
        },
      }),
    ).toBeNull()
  })

  it('切到不可用 tab 时保持当前通道（不切进必败表单）', () => {
    const capabilities: IWalnutAdminAppAuthCapabilities = {
      ...CAPABILITIES,
      otp: {
        sms: { enabled: true, sendEnabled: true, configured: true },
        email: { enabled: false, sendEnabled: false, configured: false },
      },
    }

    expect(nextOtpChannel('sms', 'email', capabilities)).toBe('sms')
    expect(nextOtpChannel('sms', 'sms', capabilities)).toBe('sms')
  })
})

describe('协议 / 发送 / 提交前置条件', () => {
  const sendBase = {
    agreed: true,
    identifierValid: true,
    channelSelectable: true,
    sending: false,
    countdown: 0,
  }

  it('协议未勾选 ⇒ 不能发送、不能提交', () => {
    expect(canSendOtpCode({ ...sendBase, agreed: false })).toBe(false)
    expect(
      canSubmitOtpCode({
        agreed: false,
        identifierValid: true,
        codeValid: true,
        channelSelectable: true,
        loading: false,
      }),
    ).toBe(false)
  })

  it('标识 / 验证码 / 通道 / 加载态任一不满足 ⇒ 不能提交', () => {
    const base = {
      agreed: true,
      identifierValid: true,
      codeValid: true,
      channelSelectable: true,
      loading: false,
    }

    expect(canSubmitOtpCode(base)).toBe(true)
    expect(canSubmitOtpCode({ ...base, identifierValid: false })).toBe(false)
    expect(canSubmitOtpCode({ ...base, codeValid: false })).toBe(false)
    expect(canSubmitOtpCode({ ...base, channelSelectable: false })).toBe(false)
    expect(canSubmitOtpCode({ ...base, loading: true })).toBe(false)
  })

  it('倒计时中 / 发送中 ⇒ 不能再发', () => {
    expect(canSendOtpCode(sendBase)).toBe(true)
    expect(canSendOtpCode({ ...sendBase, countdown: 1 })).toBe(false)
    expect(canSendOtpCode({ ...sendBase, sending: true })).toBe(false)
    expect(canSendOtpCode({ ...sendBase, identifierValid: false })).toBe(false)
    expect(canSendOtpCode({ ...sendBase, channelSelectable: false })).toBe(false)
  })
})

describe('倒计时', () => {
  it('60s 递减到 0，之后保持 0 不出负数', () => {
    let remaining = 60

    for (let i = 0; i < 60; i += 1) remaining = tickCountdown(remaining)
    expect(remaining).toBe(0)

    remaining = tickCountdown(remaining)
    expect(remaining).toBe(0)
  })

  it('非法输入按 0 处理', () => {
    expect(tickCountdown(-1)).toBe(0)
    expect(tickCountdown(Number.NaN)).toBe(0)
  })
})

describe('协议链接配置', () => {
  it('未配置构建期 env 时保持空串（页面只展示文字，不渲染 404 链接）', () => {
    expect(LOGIN_AGREEMENT_URLS.userAgreement).toBe('')
    expect(LOGIN_AGREEMENT_URLS.privacyPolicy).toBe('')
  })

  it('只接受无凭据段的 https 绝对地址；http / 非法 / javascript 协议一律回落空串', () => {
    expect(resolveLoginAgreementUrl(' https://legal.example.com/user-agreement ')).toBe(
      'https://legal.example.com/user-agreement',
    )
    expect(resolveLoginAgreementUrl('https://legal.example.com/privacy?lang=zh#top')).toBe(
      'https://legal.example.com/privacy?lang=zh#top',
    )
    expect(resolveLoginAgreementUrl('http://legal.example.com/user')).toBe('')
    expect(resolveLoginAgreementUrl('javascript:alert(1)')).toBe('')
    expect(resolveLoginAgreementUrl('https://user:pass@legal.example.com/user')).toBe('')
    expect(resolveLoginAgreementUrl('not a url')).toBe('')
    expect(resolveLoginAgreementUrl('   ')).toBe('')
    expect(resolveLoginAgreementUrl(undefined)).toBe('')
    expect(resolveLoginAgreementUrl(null)).toBe('')
  })

  it('resolveLoginAgreementUrls 分别校验两个链接（一个非法不影响另一个）', () => {
    expect(
      resolveLoginAgreementUrls({
        userAgreement: 'https://legal.example.com/user',
        privacyPolicy: 'http://legal.example.com/privacy',
      }),
    ).toEqual({
      userAgreement: 'https://legal.example.com/user',
      privacyPolicy: '',
    })
  })

  it('kind 白名单只认 userAgreement / privacyPolicy（防任意 web-view 路径）', () => {
    expect(isLoginAgreementKind('userAgreement')).toBe(true)
    expect(isLoginAgreementKind('privacyPolicy')).toBe(true)
    expect(isLoginAgreementKind('https://evil.example.com')).toBe(false)
    expect(isLoginAgreementKind(undefined)).toBe(false)
  })
})
