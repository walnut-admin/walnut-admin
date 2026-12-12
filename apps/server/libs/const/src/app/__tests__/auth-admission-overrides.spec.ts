import type { IWalnutAdminAuthAdmissionOverride } from '../auth-admission-overrides'
import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  resolveWalnutAdminAuthAdmissionOverride,
  shouldSkipWalnutAdminAuthCapForOverride,
} from '../auth-admission-overrides'

/**
 * K3 · 静态准入 override 契约：signout 的 native CAP 例外只按「端点 + 显式声明端」
 * 收窄；admin-mobile 不在条目里就不放行；策略读失败 / require_cap=true / 设备未验证
 * （且条目不允许无设备）都不跳过。
 */

const SIGNOUT_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/w/v1/auth/signout')!

function skipInput(
  overrides: Partial<Parameters<typeof shouldSkipWalnutAdminAuthCapForOverride>[0]> = {},
) {
  return {
    entry: SIGNOUT_ENTRY,
    declaredClientType: ClientType.MINIAPP,
    declarationValid: true,
    declaredRealm: Realm.APP,
    deviceVerified: false,
    policyStatus: true,
    policyRequiresCap: false,
    policyReadFailed: false,
    ...overrides,
  }
}

describe('auth admission overrides：解析 / 有效期', () => {
  it('pOST /auth/signout（带全局前缀）命中唯一条目；其它端点不命中', () => {
    expect(SIGNOUT_ENTRY).toMatchObject({
      method: 'POST',
      path: '/auth/signout',
      realmAny: true,
      nativeCapExempt: true,
      allowWithoutVerifiedDevice: true,
      owner: 'auth-kernel/K3',
    })
    expect(SIGNOUT_ENTRY.expiresAt).toBeTruthy()
    expect(SIGNOUT_ENTRY.reason).toBeTruthy()

    expect(resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/refresh')).toBeUndefined()
    expect(resolveWalnutAdminAuthAdmissionOverride('GET', '/auth/signout')).toBeUndefined()
  })

  it('有效期按 UTC 日末比较：过期日期判不活跃', () => {
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(SIGNOUT_ENTRY, new Date('2027-01-01T00:00:00Z')),
    ).toBe(true)
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(SIGNOUT_ENTRY, new Date('2028-01-01T00:00:00Z')),
    ).toBe(false)
  })
})

describe('auth admission overrides：CAP 跳过条件', () => {
  it('miniapp + 无设备事实（DeviceFree）+ 策略 ok → 跳过（signout 条目允许无设备）', () => {
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput())).toBe(true)
  })

  it('admin-mobile 不在 signout 条目的 clientTypes → 不跳过（不得自动继承）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.ADMIN_MOBILE, declaredRealm: Realm.ADMIN }),
      ),
    ).toBe(false)
  })

  it('显式 admin-mobile 条目（M0b 契约）：设备已验证 + 策略 ok 才跳过', () => {
    const adminMobileEntry: IWalnutAdminAuthAdmissionOverride = {
      method: 'POST',
      path: '/auth/opaque/user/login/start',
      clientTypes: [ClientType.ADMIN_MOBILE],
      realmAny: true,
      nativeCapExempt: true,
      allowWithoutVerifiedDevice: false,
      owner: 'm0b/admin-mobile',
      reason: 'admin-mobile login entry has no cap.js channel',
      expiresAt: '2027-12-31',
    }
    const base = {
      entry: adminMobileEntry,
      declaredClientType: ClientType.ADMIN_MOBILE,
      declarationValid: true,
      declaredRealm: Realm.ADMIN,
      policyStatus: true,
      policyRequiresCap: false,
      policyReadFailed: false,
    }

    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...base, deviceVerified: false })).toBe(false)
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...base, deviceVerified: true })).toBe(true)
  })

  it('策略读失败 / require_cap=true / 声明非法 / 浏览器端 → 一律不跳过', () => {
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput({ policyReadFailed: true }))).toBe(
      false,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput({ policyRequiresCap: true }))).toBe(
      false,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput({ declarationValid: false }))).toBe(
      false,
    )
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.ADMIN_WEB, declaredRealm: Realm.ADMIN }),
      ),
    ).toBe(false)
  })
})
