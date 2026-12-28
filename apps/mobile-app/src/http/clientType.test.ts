import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'
import {
  assertMobileEndpointAllowed,
  MOBILE_APP_CLIENT_TYPE,
  MOBILE_APP_SIGN_UA,
  MobileEndpointAccessError,
} from './clientType'

describe('单载体常量', () => {
  it('clientType 固定 mobile-app，签名通道固定 MINIAPP_SIGN_UA', () => {
    expect(MOBILE_APP_CLIENT_TYPE).toBe('mobile-app')
    expect(MOBILE_APP_SIGN_UA).toBe(MINIAPP_SIGN_UA)
  })
})

describe('assertMobileEndpointAllowed（载体 + 登录态准入）', () => {
  it('已认证会话不因账号类别拦截管理 / 自助 / 扫码 / MFA 端点', () => {
    for (const path of [
      '/auth/otp/send',
      '/auth/mfa/status',
      '/auth/qr/scan',
      '/auth/qr/confirm',
      '/auth/opaque/login/start',
      '/auth/opaque/user/status',
      '/auth/opaque/admin/password/update/start',
      '/auth/app/capabilities',
      '/auth/app/password/login',
      '/system/user/mfa/totp/verify',
      '/system/user/me/mfa-status',
      '/system/user/identity/status/login',
      '/security/sensitive/verify',
      '/system/user/list',
    ]) {
      expect(() => assertMobileEndpointAllowed(path, true), path).not.toThrow()
    }
  })

  it('匿名只放公共登录 / 引导端点，拒绝登录后端点', () => {
    for (const path of [
      '/auth/otp/send',
      '/auth/otp/verify',
      '/auth/opaque/login/start',
      '/auth/opaque/login/finish',
      '/auth/opaque/user/password/forget/send',
      '/auth/capabilities',
      '/auth/app/capabilities',
      '/auth/password/strength/check',
      '/auth/refresh',
      '/auth/signout',
      '/auth/opaque/user/password/forget/start',
      '/system/device/initial',
      '/security/sign/challenge',
      '/security/sign/initial',
      '/security/sign/aes-key',
      '/security/cap/challenge',
      '/security/cap/redeem',
    ]) {
      expect(() => assertMobileEndpointAllowed(path, false), path).not.toThrow()
    }

    for (const path of [
      '/auth/qr/scan',
      '/auth/opaque/user/status',
      '/auth/opaque/admin/password/update/start',
      '/auth/mfa/status',
      '/system/user/mfa/totp/verify',
      '/system/user/me',
      '/security/sensitive/verify',
      '/auth/keys',
      '/auth/session-key/challenge',
    ]) {
      expect(() => assertMobileEndpointAllowed(path, false), path).toThrow(
        MobileEndpointAccessError,
      )
    }
  })

  it('小程序专属入口与浏览器 OAuth 对 mobile 载体恒拒绝', () => {
    for (const path of [
      '/auth/wechat/login',
      '/auth/wechat/status',
      '/auth/google',
      '/auth/oauth/github/url',
    ]) {
      expect(() => assertMobileEndpointAllowed(path, true), path).toThrow(MobileEndpointAccessError)
      expect(() => assertMobileEndpointAllowed(path, false), path).toThrow(
        MobileEndpointAccessError,
      )
    }
  })

  it('绝对 URL / 非路径直接拒绝（不能把固定端带出去）', () => {
    for (const path of ['https://evil.example/x', 'system/user/me', 'auth/otp/send']) {
      expect(() => assertMobileEndpointAllowed(path, false), path).toThrow(
        MobileEndpointAccessError,
      )
      expect(() => assertMobileEndpointAllowed(path, true), path).toThrow(MobileEndpointAccessError)
    }
  })

  it('前缀按路径段匹配，不误伤相似前缀', () => {
    expect(() => assertMobileEndpointAllowed('/auth/apple', true)).not.toThrow()
    expect(() => assertMobileEndpointAllowed('/auth/qrcode', true)).not.toThrow()
    expect(() => assertMobileEndpointAllowed('/auth/qrcode', false)).toThrow(
      MobileEndpointAccessError,
    )
  })

  it('拒绝结果携带载体与登录态事实，不依赖账号属性', () => {
    try {
      assertMobileEndpointAllowed('/auth/qr/scan', false)
      throw new Error('expected rejection')
    } catch (error) {
      expect(error).toBeInstanceOf(MobileEndpointAccessError)
      expect(error).toMatchObject({
        path: '/auth/qr/scan',
        authenticated: false,
      })
    }
  })
})
