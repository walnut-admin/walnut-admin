import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  resolveWalnutAdminAuthAdmissionOverride,
  resolveWalnutAdminAuthAdmissionOverrides,
  shouldSkipWalnutAdminAuthCapForOverride,
} from '../auth-admission-overrides'

/**
 * K3 / M0b · 静态准入 override 契约：signout 的 native CAP 例外只按「端点 + 显式声明端」
 * 收窄；admin-mobile 的登录入口由 M0b 显式登记（OTP send/verify + OPAQUE
 * start/finish/client-error），但**声明本身不降档**：设备已验证 + 策略读取成功 +
 * status=true + require_cap=false 才跳过。
 */

const SIGNOUT_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/w/v1/auth/signout')!
const OPAQUE_START_ENTRY = resolveWalnutAdminAuthAdmissionOverride(
  'POST',
  '/w/v1/auth/opaque/user/login/start',
)!
const OPAQUE_FINISH_ENTRY = resolveWalnutAdminAuthAdmissionOverride(
  'POST',
  '/auth/opaque/user/login/finish',
)!
const OPAQUE_CLIENT_ERROR_ENTRY = resolveWalnutAdminAuthAdmissionOverride(
  'POST',
  '/auth/opaque/user/login/client-error',
)!
const OTP_SEND_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/otp/send')!
const OTP_VERIFY_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/otp/verify')!
const MFA_VERIFY_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/mfa/verify')!
const REFRESH_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/refresh')!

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

function adminMobileLoginInput(
  entry: ReturnType<typeof resolveWalnutAdminAuthAdmissionOverride>,
  overrides: Partial<Parameters<typeof shouldSkipWalnutAdminAuthCapForOverride>[0]> = {},
) {
  return {
    entry,
    declaredClientType: ClientType.ADMIN_MOBILE,
    declarationValid: true,
    declaredRealm: Realm.ADMIN,
    deviceVerified: true,
    policyStatus: true,
    policyRequiresCap: false,
    policyReadFailed: false,
    ...overrides,
  }
}

describe('auth admission overrides：解析 / 有效期', () => {
  it('signout 条目（带全局前缀）命中；其它端点不误命中', () => {
    expect(SIGNOUT_ENTRY).toMatchObject({
      method: 'POST',
      path: '/auth/signout',
      clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP, ClientType.ADMIN_MOBILE],
      realmAny: true,
      nativeCapExempt: true,
      allowWithoutVerifiedDevice: true,
      owner: 'auth-kernel/M0b',
    })
    expect(SIGNOUT_ENTRY.expiresAt).toBeTruthy()
    expect(SIGNOUT_ENTRY.reason).toBeTruthy()

    expect(resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/permissions')).toBeUndefined()
    expect(resolveWalnutAdminAuthAdmissionOverride('GET', '/auth/signout')).toBeUndefined()
  })

  it('m0b 登录端点逐条登记（OTP send/verify + OPAQUE start/finish/client-error）', () => {
    expect(OPAQUE_START_ENTRY).toMatchObject({
      method: 'POST',
      path: '/auth/opaque/user/login/start',
      clientTypes: [ClientType.ADMIN_MOBILE],
      realmAny: true,
      nativeCapExempt: true,
      allowWithoutVerifiedDevice: false,
      owner: 'auth-kernel/M0b',
    })
    expect(OPAQUE_FINISH_ENTRY).toMatchObject({
      path: '/auth/opaque/user/login/finish',
      clientTypes: [ClientType.ADMIN_MOBILE],
    })
    expect(OPAQUE_CLIENT_ERROR_ENTRY).toMatchObject({
      path: '/auth/opaque/user/login/client-error',
      clientTypes: [ClientType.ADMIN_MOBILE],
      realmAny: true,
      nativeCapExempt: true,
      allowWithoutVerifiedDevice: false,
      owner: 'auth-kernel/M0b',
    })
    expect(OTP_SEND_ENTRY).toMatchObject({
      path: '/auth/otp/send',
      clientTypes: [ClientType.ADMIN_MOBILE],
    })
    expect(OTP_VERIFY_ENTRY).toMatchObject({
      path: '/auth/otp/verify',
      clientTypes: [ClientType.ADMIN_MOBILE],
    })
    expect(MFA_VERIFY_ENTRY).toMatchObject({
      path: '/auth/mfa/verify',
      clientTypes: [ClientType.ADMIN_MOBILE],
    })
    expect(REFRESH_ENTRY).toMatchObject({
      path: '/auth/refresh',
      clientTypes: [ClientType.ADMIN_MOBILE],
    })

    // 登录端点的条目不允许无设备（与 signout 的 DeviceFree 语义明确不同）
    for (const entry of [
      OPAQUE_START_ENTRY,
      OPAQUE_FINISH_ENTRY,
      OPAQUE_CLIENT_ERROR_ENTRY,
      OTP_SEND_ENTRY,
      OTP_VERIFY_ENTRY,
      MFA_VERIFY_ENTRY,
      REFRESH_ENTRY,
    ]) {
      expect(entry.allowWithoutVerifiedDevice).toBe(false)
      expect(entry.owner).toBe('auth-kernel/M0b')
      expect(entry.reason).toBeTruthy()
      expect(
        isWalnutAdminAuthAdmissionOverrideActive(entry, new Date('2027-12-31T12:00:00Z')),
      ).toBe(true)
      expect(
        isWalnutAdminAuthAdmissionOverrideActive(entry, new Date('2028-01-01T00:00:00Z')),
      ).toBe(false)
    }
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

  it('admin-mobile 在 signout 条目的 clientTypes 内 → 跳过（M0b 显式登记，DeviceFree 允许无设备）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.ADMIN_MOBILE, declaredRealm: Realm.ADMIN }),
      ),
    ).toBe(true)
  })

  it('浏览器声明仍不受 signout 条目影响（admin-web 不跳过）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.ADMIN_WEB, declaredRealm: Realm.ADMIN }),
      ),
    ).toBe(false)
  })

  it('m0b 登录条目：设备已验证 + 策略 ok 才跳过', () => {
    expect(shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(OPAQUE_START_ENTRY))).toBe(
      true,
    )
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(OPAQUE_FINISH_ENTRY)),
    ).toBe(true)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(OPAQUE_CLIENT_ERROR_ENTRY)),
    ).toBe(true)
    expect(shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(OTP_SEND_ENTRY))).toBe(
      true,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(OTP_VERIFY_ENTRY))).toBe(
      true,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(MFA_VERIFY_ENTRY))).toBe(
      true,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(REFRESH_ENTRY))).toBe(true)

    // 设备未验证（非 DeviceFree 登录端点）→ 不跳过
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminMobileLoginInput(OPAQUE_START_ENTRY, { deviceVerified: false }),
      ),
    ).toBe(false)
  })

  it('m0b 登录条目：策略失败 / 停用 / require_cap=true → 一律不跳过', () => {
    const cases = [
      { policyReadFailed: true },
      { policyStatus: false },
      { policyRequiresCap: true },
    ] as const

    for (const patch of cases) {
      expect(
        shouldSkipWalnutAdminAuthCapForOverride(adminMobileLoginInput(OPAQUE_START_ENTRY, patch)),
      ).toBe(false)
    }
  })

  it('m0b 登录条目只认 admin-mobile：浏览器 / 其它 native 声明不跳过', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminMobileLoginInput(OPAQUE_START_ENTRY, {
          declaredClientType: ClientType.ADMIN_WEB,
          declaredRealm: Realm.ADMIN,
        }),
      ),
    ).toBe(false)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminMobileLoginInput(OPAQUE_START_ENTRY, {
          declaredClientType: ClientType.MINIAPP,
          declaredRealm: Realm.APP,
        }),
      ),
    ).toBe(false)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminMobileLoginInput(OPAQUE_START_ENTRY, { declarationValid: false }),
      ),
    ).toBe(false)
  })

  it('m0b 条目不外溢：未命中条目（undefined）一律不跳过', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride({
        ...adminMobileLoginInput(OPAQUE_START_ENTRY),
        entry: undefined,
      }),
    ).toBe(false)
  })

  it('k7b admin native 例外：miniapp / mobile-app 条目独立登记，K7b 单域时不可达', () => {
    const otpSendEntries = resolveWalnutAdminAuthAdmissionOverrides('POST', '/auth/otp/send')
    expect(otpSendEntries).toHaveLength(2)
    expect(otpSendEntries[0]).toMatchObject({ clientTypes: [ClientType.ADMIN_MOBILE] })

    const adminNative = otpSendEntries[1]!
    expect(adminNative).toMatchObject({
      path: '/auth/otp/send',
      clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
      realmAny: true,
      nativeCapExempt: true,
      allowWithoutVerifiedDevice: false,
      adminNativeOnly: true,
      requiresSignAndMfa: true,
      owner: 'auth-realm/K7b',
    })
    expect(adminNative.expiresAt).toBeTruthy()
    expect(adminNative.reason).toBeTruthy()

    for (const path of ['/auth/otp/verify', '/auth/mfa/verify', '/auth/refresh'] as const) {
      const entries = resolveWalnutAdminAuthAdmissionOverrides('POST', path)
      expect(
        entries.some(
          (entry) =>
            entry.adminNativeOnly === true &&
            entry.clientTypes.includes(ClientType.MINIAPP) &&
            entry.clientTypes.includes(ClientType.MOBILE_APP),
        ),
        path,
      ).toBe(true)
    }
  })

  it('k7b admin native 例外：载体未放开 admin 时不可达（运行期 K7b）', () => {
    const entry = resolveWalnutAdminAuthAdmissionOverrides('POST', '/auth/otp/verify').find(
      (item) => item.adminNativeOnly === true,
    )!

    expect(
      shouldSkipWalnutAdminAuthCapForOverride({
        entry,
        declaredClientType: ClientType.MINIAPP,
        declarationValid: true,
        declaredRealm: Realm.APP,
        deviceVerified: true,
        policyStatus: true,
        policyRequiresCap: false,
        policyRequiresSign: true,
        policyRequiresMfa: true,
        policyReadFailed: false,
      }),
    ).toBe(false)
  })

  it('k7b admin native 例外：K7c 载体放开 admin 后，设备 + 策略 + sign/MFA 全部满足才跳过', () => {
    const entry = resolveWalnutAdminAuthAdmissionOverrides('POST', '/auth/otp/verify').find(
      (item) => item.adminNativeOnly === true,
    )!
    const input = {
      entry,
      declaredClientType: ClientType.MINIAPP,
      declarationValid: true,
      declaredRealm: Realm.APP,
      deviceVerified: true,
      policyStatus: true,
      policyRequiresCap: false,
      policyRequiresSign: true,
      policyRequiresMfa: true,
      carrierAllowedRealms: [Realm.ADMIN, Realm.APP],
      policyReadFailed: false,
    } as const

    expect(shouldSkipWalnutAdminAuthCapForOverride(input)).toBe(true)
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...input, deviceVerified: false })).toBe(false)
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...input, policyRequiresCap: true })).toBe(
      false,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...input, policyRequiresSign: false })).toBe(
      false,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...input, policyRequiresMfa: false })).toBe(
      false,
    )
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...input, policyStatus: false })).toBe(false)
    expect(shouldSkipWalnutAdminAuthCapForOverride({ ...input, policyReadFailed: true })).toBe(
      false,
    )
  })

  it('策略读失败 / require_cap=true / 声明非法 / 浏览器端 → 一律不跳过（signout）', () => {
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
