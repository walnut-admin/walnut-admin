import type { IWalnutAdminAuthAdmissionOverride } from '../auth-admission-overrides'
import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  resolveWalnutAdminAuthAdmissionOverride,
  resolveWalnutAdminAuthAdmissionOverrides,
  shouldSkipWalnutAdminAuthCapForOverride,
  WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES,
} from '../auth-admission-overrides'

/**
 * 静态准入 override 契约：四端（含 miniapp 的 `cap-wx`）都具备标准 CAP 求解能力，
 * 登记表为空 —— miniapp 的 OTP / MFA / refresh CAP 等价门禁与 signout 静态例外已移除
 * （signout 改由端点 `@CapFree` 声明）。下面用合成条目覆盖纯判定函数本身，确认
 * 「声明端 / 设备 / 策略」条件仍然按原语义收窄。
 */

const SYNTHETIC_ENTRY: IWalnutAdminAuthAdmissionOverride = {
  method: 'POST',
  path: '/auth/synthetic',
  clientTypes: [ClientType.MINIAPP],
  realmAny: true,
  nativeCapExempt: true,
  allowWithoutVerifiedDevice: false,
  owner: 'auth-kernel/test',
  reason: 'pure decision coverage only',
  expiresAt: '2099-12-31',
}

function skipInput(
  overrides: Partial<Parameters<typeof shouldSkipWalnutAdminAuthCapForOverride>[0]> = {},
) {
  return {
    entry: SYNTHETIC_ENTRY,
    declaredClientType: ClientType.MINIAPP,
    declarationValid: true,
    declaredRealm: Realm.APP,
    deviceVerified: true,
    policyStatus: true,
    policyRequiresCap: false,
    policyReadFailed: false,
    ...overrides,
  }
}

describe('auth admission overrides：登记表为空（无 miniapp CAP 例外 / 无期限门禁）', () => {
  it('登记表为空数组：miniapp / signout / OTP / MFA / refresh / opaque 均不命中任何条目', () => {
    expect(WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES).toEqual([])

    for (const [method, path] of [
      ['POST', '/w/v1/auth/signout'],
      ['POST', '/auth/otp/send'],
      ['POST', '/auth/otp/verify'],
      ['POST', '/auth/mfa/verify'],
      ['POST', '/auth/refresh'],
      ['POST', '/auth/opaque/login/start'],
      ['POST', '/auth/opaque/login/finish'],
      ['POST', '/auth/opaque/user/login/start'],
    ] as const) {
      expect(resolveWalnutAdminAuthAdmissionOverrides(method, path), `${method} ${path}`).toEqual(
        [],
      )
      expect(
        resolveWalnutAdminAuthAdmissionOverride(method, path),
        `${method} ${path}`,
      ).toBeUndefined()
    }
  })

  it('有效期按 UTC 日末比较：过期日期判不活跃', () => {
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(SYNTHETIC_ENTRY, new Date('2099-12-31T12:00:00Z')),
    ).toBe(true)
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(SYNTHETIC_ENTRY, new Date('2100-01-01T00:00:00Z')),
    ).toBe(false)
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(
        { ...SYNTHETIC_ENTRY, expiresAt: 'not-a-date' },
        new Date('2000-01-01T00:00:00Z'),
      ),
    ).toBe(false)
  })
})

describe('auth admission overrides：CAP 跳过判定（合成条目）', () => {
  it('native 声明 + 设备已验证 + 策略 ok → 跳过；浏览器声明不跳过', () => {
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput())).toBe(true)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.MOBILE_APP }),
      ),
    ).toBe(false)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.ADMIN_WEB, declaredRealm: Realm.ADMIN }),
      ),
    ).toBe(false)
  })

  it('策略失败 / 停用 / require_cap=true / 设备未验证 / 声明非法 / 过期 → 不跳过', () => {
    for (const patch of [
      { policyReadFailed: true },
      { policyStatus: false },
      { policyRequiresCap: true },
      { deviceVerified: false },
      { declarationValid: false },
      { declaredClientType: null },
      { entry: undefined },
      { entry: { ...SYNTHETIC_ENTRY, nativeCapExempt: false } },
      { now: new Date('2100-01-01T00:00:00Z') },
    ] as const) {
      expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput(patch)), JSON.stringify(patch)).toBe(
        false,
      )
    }
  })

  it('allowWithoutVerifiedDevice=true 可放行无设备事实（signout 语义的通用能力）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({
          entry: { ...SYNTHETIC_ENTRY, allowWithoutVerifiedDevice: true },
          deviceVerified: false,
        }),
      ),
    ).toBe(true)
  })
})
