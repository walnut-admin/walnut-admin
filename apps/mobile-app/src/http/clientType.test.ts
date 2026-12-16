import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'
import {
  assertRealmAllowsRequest,
  MOBILE_APP_CLIENT_TYPE,
  MOBILE_APP_SIGN_UA,
  MobileRealmEndpointError,
} from './clientType'

describe('单载体常量', () => {
  it('clientType 固定 mobile-app，签名通道固定 MINIAPP_SIGN_UA', () => {
    expect(MOBILE_APP_CLIENT_TYPE).toBe('mobile-app')
    expect(MOBILE_APP_SIGN_UA).toBe(MINIAPP_SIGN_UA)
  })
})

describe('assertRealmAllowsRequest（按会话 realm 的端点约束）', () => {
  it('admin realm 放行扫码 / MFA / 管理员口令 / 统一 OPAQUE 自助端点，拒绝 app 专属端点', () => {
    expect(() => assertRealmAllowsRequest('admin', '/auth/otp/send')).not.toThrow()
    expect(() => assertRealmAllowsRequest('admin', '/auth/mfa/status')).not.toThrow()
    expect(() => assertRealmAllowsRequest('admin', '/auth/qr/scan')).not.toThrow()
    expect(() => assertRealmAllowsRequest('admin', '/auth/opaque/login/start')).not.toThrow()
    expect(() => assertRealmAllowsRequest('admin', '/auth/opaque/user/status')).not.toThrow()
    expect(() => assertRealmAllowsRequest('admin', '/system/user/mfa/totp/verify')).not.toThrow()

    expect(() => assertRealmAllowsRequest('admin', '/auth/app/capabilities')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() => assertRealmAllowsRequest('admin', '/auth/app/password/login')).toThrow(
      MobileRealmEndpointError,
    )
  })

  it('app realm 放行 app 兼容端点 / 统一 OPAQUE 自助 / 扫码确认 / MFA 与身份自助，拒绝管理员口令', () => {
    expect(() => assertRealmAllowsRequest('app', '/auth/otp/send')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/app/capabilities')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/app/password/login')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/opaque/login/start')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/opaque/user/status')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/opaque/user/register/start')).not.toThrow()

    // 扫码确认是双域能力（app 会话扫 app 票；跨域由服务端按票拒绝）
    expect(() => assertRealmAllowsRequest('app', '/auth/qr/scan')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/qr/confirm')).not.toThrow()
    // AU-19：MFA / 身份自助是双域端点；是否要求 MFA 由服务端 (realm, clientType) 策略驱动
    expect(() => assertRealmAllowsRequest('app', '/auth/mfa/status')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/system/user/mfa/totp/verify')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/system/user/me/mfa-status')).not.toThrow()
    expect(() =>
      assertRealmAllowsRequest('app', '/system/user/identity/status/login'),
    ).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/security/sensitive/verify')).not.toThrow()
    expect(() =>
      assertRealmAllowsRequest('app', '/auth/opaque/admin/password/update/start'),
    ).toThrow(MobileRealmEndpointError)
  })

  it('登录前（realm=null）不猜 realm：拒绝 admin 能力与已认证双域端点，放行统一登录 / 能力探测 / 刷新', () => {
    expect(() => assertRealmAllowsRequest(null, '/auth/otp/send')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/otp/verify')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/opaque/login/start')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/opaque/login/finish')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/capabilities')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/password/strength/check')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/refresh')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/auth/signout')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/system/device/initial')).not.toThrow()
    expect(() => assertRealmAllowsRequest(null, '/security/sign/miniapp/key')).not.toThrow()

    expect(() => assertRealmAllowsRequest(null, '/auth/qr/scan')).toThrow(MobileRealmEndpointError)
    expect(() => assertRealmAllowsRequest(null, '/auth/opaque/user/status')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() => assertRealmAllowsRequest(null, '/auth/mfa/status')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() => assertRealmAllowsRequest(null, '/system/user/mfa/totp/verify')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() =>
      assertRealmAllowsRequest(null, '/auth/opaque/admin/password/update/start'),
    ).toThrow(MobileRealmEndpointError)
  })

  it('小程序专属入口任何会话 realm 都拒绝', () => {
    for (const realm of ['admin', 'app', null] as const) {
      expect(() => assertRealmAllowsRequest(realm, '/auth/wechat/login')).toThrow(
        MobileRealmEndpointError,
      )
    }
  })

  it('绝对 URL / 非路径直接拒绝（不能把固定端带出去）', () => {
    expect(() => assertRealmAllowsRequest('admin', 'https://evil.example/x')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() => assertRealmAllowsRequest('app', 'system/user/me')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() => assertRealmAllowsRequest(null, 'auth/otp/send')).toThrow(MobileRealmEndpointError)
  })

  it('前缀按路径段匹配，不误伤相似前缀', () => {
    expect(() => assertRealmAllowsRequest('admin', '/auth/apple')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/qrcode')).not.toThrow()
  })

  it('同一路径只随会话 realm 变化，没有 header / target 逃生口', () => {
    expect(() => assertRealmAllowsRequest('admin', '/auth/qr/scan')).not.toThrow()
    expect(() => assertRealmAllowsRequest('app', '/auth/qr/scan')).not.toThrow()
    // 登录前（null）仍拒绝双域扫码 / MFA 端点；没有 header / target 逃生口
    expect(() => assertRealmAllowsRequest(null, '/auth/qr/scan')).toThrow(MobileRealmEndpointError)
    expect(() => assertRealmAllowsRequest(null, '/auth/mfa/status')).toThrow(
      MobileRealmEndpointError,
    )
    expect(() => assertRealmAllowsRequest('app', '/auth/mfa/status')).not.toThrow()
  })
})
