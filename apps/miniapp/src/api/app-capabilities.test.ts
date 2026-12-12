import type { IWalnutAdminAppAuthCapabilities } from '@walnut/contract'
import { AuthRoutes } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import {
  getOtpChannelCapability,
  loadAppAuthCapabilities,
  MINIAPP_WECHAT_OPENID_ENABLED,
  normalizeAppAuthCapabilities,
  shouldShowWechatLogin,
} from './app-capabilities'

const ALL_ENABLED: IWalnutAdminAppAuthCapabilities = {
  password: { enabled: false },
  otp: {
    sms: { enabled: true, sendEnabled: true, configured: true },
    email: { enabled: true, sendEnabled: true, configured: true },
  },
  wechat: { enabled: true, legacy: true },
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('normalizeAppAuthCapabilities（wire 不可信输入）', () => {
  it('合法响应原样收窄', () => {
    expect(normalizeAppAuthCapabilities(ALL_ENABLED)).toEqual(ALL_ENABLED)
  })

  it('缺字段 / 非布尔值一律按 false（不把字符串 "true" 当开启）', () => {
    const normalized = normalizeAppAuthCapabilities({
      password: { enabled: 'yes' },
      otp: {
        sms: { enabled: 1, sendEnabled: 'true', configured: null },
        email: {},
      },
      wechat: { enabled: 1, legacy: false },
    })

    expect(normalized).toEqual({
      password: { enabled: false },
      otp: {
        sms: { enabled: false, sendEnabled: false, configured: false },
        email: { enabled: false, sendEnabled: false, configured: false },
      },
      wechat: { enabled: false, legacy: true },
    })
  })

  it('形状完全不对（null / 缺 otp）返回 null', () => {
    expect(normalizeAppAuthCapabilities(null)).toBeNull()
    expect(normalizeAppAuthCapabilities([])).toBeNull()
    expect(normalizeAppAuthCapabilities({ wechat: { enabled: true } })).toBeNull()
  })
})

describe('loadAppAuthCapabilities（fail-open）', () => {
  it('成功时走 GET /auth/app/capabilities 并返回收窄结果', async () => {
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(ALL_ENABLED)

    await expect(loadAppAuthCapabilities()).resolves.toEqual(ALL_ENABLED)
    expect(get).toHaveBeenCalledWith({ url: AuthRoutes.APP_CAPABILITIES })
  })

  it('网络失败返回 null（页面 fail-open，不显示「通道全部关闭」）', async () => {
    vi.spyOn(httpClient, 'get').mockRejectedValue(new Error('network down'))

    await expect(loadAppAuthCapabilities()).resolves.toBeNull()
  })

  it('坏形状返回 null', async () => {
    vi.spyOn(httpClient, 'get').mockResolvedValue({ otp: null })

    await expect(loadAppAuthCapabilities()).resolves.toBeNull()
  })
})

describe('getOtpChannelCapability / shouldShowWechatLogin', () => {
  it('capabilities 未知时 fail-open：两通道都按可用返回', () => {
    expect(getOtpChannelCapability(null, 'sms')).toEqual({
      enabled: true,
      sendEnabled: true,
      configured: true,
    })
    expect(getOtpChannelCapability(null, 'email')).toEqual({
      enabled: true,
      sendEnabled: true,
      configured: true,
    })
  })

  it('按 type 返回对应通道', () => {
    expect(getOtpChannelCapability(ALL_ENABLED, 'email')).toEqual(ALL_ENABLED.otp.email)
  })

  it('微信入口默认关闭（本地总开关 false）', () => {
    expect(MINIAPP_WECHAT_OPENID_ENABLED).toBe(false)
    expect(shouldShowWechatLogin(ALL_ENABLED)).toBe(false)
    // 本地开关打开 + 服务端开启才显示。
    expect(shouldShowWechatLogin(ALL_ENABLED, true)).toBe(true)
    expect(shouldShowWechatLogin(null, true)).toBe(false)
    expect(
      shouldShowWechatLogin({ ...ALL_ENABLED, wechat: { enabled: false, legacy: true } }, true),
    ).toBe(false)
  })
})
