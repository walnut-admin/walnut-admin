import { Realm, RoleMode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  HOME_ROUTE,
  MFA_ROUTE,
  MFA_SETUP_REQUIRED_NOTICE,
  needsMfaSetupNotice,
  resolveMfaRedirect,
  resolvePostLoginRoute,
} from './post-login'

const BASE_PAYLOAD = {
  userName: 'alice',
  userId: 'u1',
  roleIds: ['r1'],
  roleNames: ['admin'],
  currentRole: 'r1',
  roleMode: RoleMode.COMBINE,
  currentRoleName: 'admin',
  realm: Realm.ADMIN,
  mfaSetup: false,
  mfaVerified: false,
  mfaSetupRequired: false,
}

describe('resolvePostLoginRoute（OTP / 密码 / 微信登录共用）', () => {
  it('已绑定但本次未验证 → 进入 MFA 页，并带上回跳地址（admin / app 同规则）', () => {
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      const route = resolvePostLoginRoute({ ...BASE_PAYLOAD, realm, mfaSetup: true })

      expect(route.startsWith(`${MFA_ROUTE}?`)).toBe(true)
      expect(route).toContain(`redirect=${encodeURIComponent(HOME_ROUTE)}`)
    }
  })

  it('已验证 / 未绑定 / 旧 token 无字段 → 直接回首页', () => {
    expect(resolvePostLoginRoute({ ...BASE_PAYLOAD, mfaSetup: true, mfaVerified: true })).toBe(
      HOME_ROUTE,
    )
    expect(resolvePostLoginRoute({ ...BASE_PAYLOAD, mfaSetup: false })).toBe(HOME_ROUTE)
    expect(resolvePostLoginRoute(null)).toBe(HOME_ROUTE)
  })

  it('调用方可指定回跳页（白名单归一化仍由 MFA 页负责）', () => {
    expect(
      resolvePostLoginRoute({ ...BASE_PAYLOAD, mfaSetup: true }, '/pages/profile/index'),
    ).toContain(`redirect=${encodeURIComponent('/pages/profile/index')}`)
  })
})

describe('needsMfaSetupNotice（策略驱动的 MFA 首绑引导，不按 realm 特判）', () => {
  it('mfaSetup=false + mfaSetupRequired=true → 触发账号中心首绑引导', () => {
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      expect(
        needsMfaSetupNotice({ ...BASE_PAYLOAD, realm, mfaSetup: false, mfaSetupRequired: true }),
      ).toBe(true)
    }
    expect(MFA_SETUP_REQUIRED_NOTICE).toContain('账号中心')
    expect(MFA_SETUP_REQUIRED_NOTICE).toContain('MFA 绑定')
    expect(MFA_SETUP_REQUIRED_NOTICE).toContain('再回到小程序登录')
  })

  it('策略未要求 / 已绑定 / 已验证 / 无 payload → 不触发', () => {
    expect(needsMfaSetupNotice({ ...BASE_PAYLOAD, mfaSetup: false, mfaSetupRequired: false })).toBe(
      false,
    )
    expect(needsMfaSetupNotice({ ...BASE_PAYLOAD, mfaSetup: false })).toBe(false)
    expect(needsMfaSetupNotice({ ...BASE_PAYLOAD, mfaSetup: true, mfaSetupRequired: true })).toBe(
      false,
    )
    expect(needsMfaSetupNotice({ ...BASE_PAYLOAD, mfaSetup: true, mfaVerified: true })).toBe(false)
    expect(needsMfaSetupNotice(null)).toBe(false)
  })
})

describe('resolveMfaRedirect（防开放重定向）', () => {
  it('允许 registry 内的 /pages/... 路径（含 query / 编码）', () => {
    expect(resolveMfaRedirect('/pages/profile/index')).toBe('/pages/profile/index')
    expect(resolveMfaRedirect(encodeURIComponent('/pages/profile/index'))).toBe(
      '/pages/profile/index',
    )
    expect(resolveMfaRedirect('pages/components/index')).toBe('/pages/components/index')
  })

  it('空值 / 外链 / 协议相对 / 登录页 / MFA 自身 → 首页', () => {
    for (const value of [
      undefined,
      '',
      'https://evil.example/steal',
      '//evil.example',
      'javascript:alert(1)',
      '/pages/login/index',
      '/pages/mfa/index',
      '/pages/../login/index',
    ]) {
      expect(resolveMfaRedirect(value)).toBe(HOME_ROUTE)
    }
  })
})
