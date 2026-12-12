import { ADMIN_MOBILE_SIGN_UA, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'
import {
  assertTargetAllowsRequest,
  getMobileAppTargetConfig,
  MOBILE_APP_TARGET,
  MOBILE_APP_TARGETS,
  MobileTargetEndpointError,
  resolveMobileAppTarget,
} from './clientType'

describe('resolveMobileAppTarget（构建期固定）', () => {
  it('缺省 / 空串回落 app', () => {
    expect(resolveMobileAppTarget(undefined)).toBe('app')
    expect(resolveMobileAppTarget(null)).toBe('app')
    expect(resolveMobileAppTarget('')).toBe('app')
  })

  it('合法值原样返回', () => {
    for (const target of MOBILE_APP_TARGETS) {
      expect(resolveMobileAppTarget(target)).toBe(target)
    }
  })

  it('非法值直接失败（不静默串端）', () => {
    expect(() => resolveMobileAppTarget('admin-web')).toThrow(/VITE_MOBILE_APP_TARGET/)
    expect(() => resolveMobileAppTarget('app ')).toThrow(/VITE_MOBILE_APP_TARGET/)
  })

  it('测试环境没有覆盖 target 时默认 app', () => {
    expect(MOBILE_APP_TARGET).toBe('app')
  })
})

describe('目标配置', () => {
  it('admin-mobile：admin realm + admin-mobile UA + MFA', () => {
    const config = getMobileAppTargetConfig('admin-mobile')

    expect(config).toMatchObject({
      target: 'admin-mobile',
      clientType: 'admin-mobile',
      realm: 'admin',
      signUa: ADMIN_MOBILE_SIGN_UA,
      allowsMfa: true,
      allowsPasswordLogin: false,
      allowsQrConfirm: true,
    })
    expect(Object.isFrozen(config)).toBe(true)
  })

  it('app：app realm + miniapp UA + 无 MFA', () => {
    const config = getMobileAppTargetConfig('app')

    expect(config).toMatchObject({
      target: 'app',
      clientType: 'mobile-app',
      realm: 'app',
      signUa: MINIAPP_SIGN_UA,
      allowsMfa: false,
      allowsPasswordLogin: false,
      allowsQrConfirm: false,
    })
    expect(ADMIN_MOBILE_SIGN_UA).not.toBe(MINIAPP_SIGN_UA)
  })
})

describe('assertTargetAllowsRequest（目标 × 端点静态约束）', () => {
  it('admin-mobile 放行登录 / MFA，拒绝 app realm 自助端点', () => {
    expect(() => assertTargetAllowsRequest('admin-mobile', '/auth/otp/send')).not.toThrow()
    expect(() => assertTargetAllowsRequest('admin-mobile', '/auth/mfa/status')).not.toThrow()
    expect(() => assertTargetAllowsRequest('admin-mobile', '/auth/qr/scan')).not.toThrow()

    expect(() => assertTargetAllowsRequest('admin-mobile', '/auth/app/password/login')).toThrow(
      MobileTargetEndpointError,
    )
    expect(() =>
      assertTargetAllowsRequest('admin-mobile', '/auth/opaque/user/login/start'),
    ).toThrow(MobileTargetEndpointError)
    expect(() => assertTargetAllowsRequest('admin-mobile', '/auth/wechat/login')).toThrow(
      MobileTargetEndpointError,
    )
  })

  it('app 放行 app realm 端点，拒绝 admin realm 的 MFA / OPAQUE', () => {
    expect(() => assertTargetAllowsRequest('app', '/auth/app/password/login')).not.toThrow()
    expect(() => assertTargetAllowsRequest('app', '/auth/otp/verify')).not.toThrow()

    expect(() => assertTargetAllowsRequest('app', '/auth/qr/scan')).toThrow(
      MobileTargetEndpointError,
    )
    expect(() => assertTargetAllowsRequest('app', '/auth/qr/confirm')).toThrow(
      MobileTargetEndpointError,
    )
    expect(() => assertTargetAllowsRequest('app', '/auth/mfa/status')).toThrow(
      MobileTargetEndpointError,
    )
    expect(() => assertTargetAllowsRequest('app', '/system/user/mfa/totp/verify')).toThrow(
      MobileTargetEndpointError,
    )
    expect(() =>
      assertTargetAllowsRequest('app', '/auth/opaque/admin/password/update/start'),
    ).toThrow(MobileTargetEndpointError)
  })

  it('绝对 URL / 非路径直接拒绝（不能把固定端带出去）', () => {
    expect(() => assertTargetAllowsRequest('admin-mobile', 'https://evil.example/x')).toThrow(
      MobileTargetEndpointError,
    )
    expect(() => assertTargetAllowsRequest('app', 'system/user/me')).toThrow(
      MobileTargetEndpointError,
    )
  })

  it('前缀按路径段匹配，不误伤相似前缀', () => {
    expect(() => assertTargetAllowsRequest('admin-mobile', '/auth/apple')).not.toThrow()
  })
})
