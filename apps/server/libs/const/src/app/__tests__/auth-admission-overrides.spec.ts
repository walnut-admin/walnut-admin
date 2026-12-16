import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  isWalnutAdminAuthAdmissionOverrideActive,
  resolveWalnutAdminAuthAdmissionOverride,
  resolveWalnutAdminAuthAdmissionOverrides,
  shouldSkipWalnutAdminAuthCapForOverride,
  WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES,
  WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL,
} from '../auth-admission-overrides'

/**
 * K3 / K7b / K7c · 静态准入 override 契约：signout 的 native CAP 例外只按
 * 「端点 + 显式声明端」收窄；admin native 登录入口仅 miniapp（ADR 0044 过渡期，
 * owner = auth 后端 owner，到期日由门禁常量约束）用 `adminNativeOnly + requiresSignAndMfa`
 * 登记等价门禁 —— 声明本身不降档：设备已验证 + admin 策略读取成功 + status=true +
 * require_cap=false + 策略仍要求 sign/MFA 才跳过；mobile-app 已接标准 cap.js。
 */

const SIGNOUT_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/w/v1/auth/signout')!
const OTP_SEND_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/otp/send')!
const OTP_VERIFY_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/otp/verify')!
const MFA_VERIFY_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/mfa/verify')!
const REFRESH_ENTRY = resolveWalnutAdminAuthAdmissionOverride('POST', '/auth/refresh')!

const NATIVE_CLIENT_TYPES = [ClientType.MINIAPP, ClientType.MOBILE_APP] as const
const MINIAPP_CLIENT_TYPES = [ClientType.MINIAPP] as const
const ADMIN_NATIVE_ENTRIES = [
  OTP_SEND_ENTRY,
  OTP_VERIFY_ENTRY,
  MFA_VERIFY_ENTRY,
  REFRESH_ENTRY,
] as const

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

function adminNativeInput(
  entry: ReturnType<typeof resolveWalnutAdminAuthAdmissionOverride>,
  overrides: Partial<Parameters<typeof shouldSkipWalnutAdminAuthCapForOverride>[0]> = {},
) {
  return {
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
    ...overrides,
  }
}

describe('auth admission overrides：解析 / 有效期', () => {
  it('signout 条目（带全局前缀）命中；其它端点不误命中', () => {
    expect(SIGNOUT_ENTRY).toMatchObject({
      method: 'POST',
      path: '/auth/signout',
      clientTypes: [...NATIVE_CLIENT_TYPES],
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

  it('admin native 登录端点逐条登记（仅 miniapp；owner = auth 后端 owner，2027-12-31 到期）', () => {
    for (const [entry, path] of [
      [OTP_SEND_ENTRY, '/auth/otp/send'],
      [OTP_VERIFY_ENTRY, '/auth/otp/verify'],
      [MFA_VERIFY_ENTRY, '/auth/mfa/verify'],
      [REFRESH_ENTRY, '/auth/refresh'],
    ] as const) {
      expect(entry).toMatchObject({
        method: 'POST',
        path,
        clientTypes: [...MINIAPP_CLIENT_TYPES],
        realmAny: true,
        nativeCapExempt: true,
        allowWithoutVerifiedDevice: false,
        adminNativeOnly: true,
        requiresSignAndMfa: true,
        owner: 'auth-backend-owner',
        expiresAt: '2027-12-31',
      })
      expect(entry.reason).toBeTruthy()

      expect(
        isWalnutAdminAuthAdmissionOverrideActive(entry, new Date('2027-12-31T12:00:00Z')),
      ).toBe(true)
      expect(
        isWalnutAdminAuthAdmissionOverrideActive(entry, new Date('2028-01-01T00:00:00Z')),
      ).toBe(false)
    }
  })

  it('aDR 0044：mobile-app 不在任何 adminNativeOnly CAP 例外里；miniapp 到期日等于门禁常量且不得静默续期', () => {
    for (const entry of WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES) {
      if (entry.adminNativeOnly === true) {
        expect(entry.clientTypes, `${entry.method} ${entry.path}`).not.toContain(
          ClientType.MOBILE_APP,
        )
        expect(entry.clientTypes, `${entry.method} ${entry.path}`).not.toContain(
          ClientType.ADMIN_DESKTOP,
        )
      }
    }

    expect(WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL).toBe('2027-12-31')
    for (const entry of ADMIN_NATIVE_ENTRIES) {
      expect(entry.owner).toBe('auth-backend-owner')
      expect(entry.expiresAt).toBe(WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL)
      expect(entry.expiresAt).toBe('2027-12-31')
    }
  })

  it('opaque 不再有已移除载体的条目（管理员在原生端不用 OPAQUE；另立批次）', () => {
    for (const path of [
      '/auth/opaque/user/login/start',
      '/auth/opaque/user/login/finish',
      '/auth/opaque/user/login/client-error',
    ]) {
      expect(resolveWalnutAdminAuthAdmissionOverrides('POST', path)).toEqual([])
    }
  })

  it('otp/send 只有一条 admin native 条目（admin-mobile 已移除；mobile-app 已接标准 CAP）', () => {
    expect(resolveWalnutAdminAuthAdmissionOverrides('POST', '/auth/otp/send')).toHaveLength(1)
    expect(OTP_SEND_ENTRY?.clientTypes).toEqual([...MINIAPP_CLIENT_TYPES])
    expect(OTP_SEND_ENTRY?.clientTypes).not.toContain(ClientType.MOBILE_APP)
    expect(OTP_SEND_ENTRY?.adminNativeOnly).toBe(true)
  })

  it('有效期按 UTC 日末比较：过期日期判不活跃', () => {
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(SIGNOUT_ENTRY, new Date('2027-01-01T00:00:00Z')),
    ).toBe(true)
    expect(
      isWalnutAdminAuthAdmissionOverrideActive(SIGNOUT_ENTRY, new Date('2028-01-01T00:00:00Z')),
    ).toBe(false)
  })

  it('当前日期下所有登记条目必须未过期（到期先红，不允许静默续期）', () => {
    const now = new Date()

    for (const entry of WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES) {
      expect(
        isWalnutAdminAuthAdmissionOverrideActive(entry, now),
        `${entry.method} ${entry.path} expiresAt=${entry.expiresAt}`,
      ).toBe(true)
    }
  })
})

describe('auth admission overrides：CAP 跳过条件', () => {
  it('miniapp / mobile-app + 无设备事实（DeviceFree）+ 策略 ok → 跳过（signout）', () => {
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput())).toBe(true)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ declaredClientType: ClientType.MOBILE_APP }),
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

  it('admin native 登录条目：设备 + 策略 + sign/MFA 全部满足才跳过（仅 miniapp）', () => {
    for (const entry of ADMIN_NATIVE_ENTRIES) {
      expect(shouldSkipWalnutAdminAuthCapForOverride(adminNativeInput(entry))).toBe(true)
    }

    // mobile-app 已不在 miniapp 例外条目内 → 声明 mobile-app 不跳过
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, { declaredClientType: ClientType.MOBILE_APP }),
      ),
    ).toBe(false)

    // 设备未验证（非 DeviceFree 登录端点）→ 不跳过
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, { deviceVerified: false }),
      ),
    ).toBe(false)
  })

  it('admin native 登录条目：策略失败 / 停用 / require_cap=true / sign 或 MFA 缺失 → 不跳过', () => {
    const cases = [
      { policyReadFailed: true },
      { policyStatus: false },
      { policyRequiresCap: true },
      { policyRequiresSign: false },
      { policyRequiresSign: undefined },
      { policyRequiresMfa: false },
      { policyRequiresMfa: undefined },
    ] as const

    for (const patch of cases) {
      expect(
        shouldSkipWalnutAdminAuthCapForOverride(adminNativeInput(OTP_VERIFY_ENTRY, patch)),
      ).toBe(false)
    }
  })

  it('admin native 登录条目只认原生声明：浏览器 / 非法声明不跳过', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_SEND_ENTRY, {
          declaredClientType: ClientType.ADMIN_WEB,
          declaredRealm: Realm.ADMIN,
        }),
      ),
    ).toBe(false)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_SEND_ENTRY, { declarationValid: false }),
      ),
    ).toBe(false)
  })

  it('admin native 条目要求载体画像允许 admin（K7c 默认允许；显式收窄则不可达）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, { carrierAllowedRealms: [Realm.APP] }),
      ),
    ).toBe(false)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, { carrierAllowedRealms: [Realm.APP, Realm.ADMIN] }),
      ),
    ).toBe(true)
  })

  it('过期条目一律不跳过（`now` 注入；过期即 CI 先红，不靠运行期降档）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, { now: new Date('2028-01-01T00:00:00Z') }),
      ),
    ).toBe(false)
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, { now: new Date('2026-12-14T00:00:00Z') }),
      ),
    ).toBe(true)
  })

  it('policyRealm=app 时不套用 requiresSignAndMfa（admin realm 仍套用）', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, {
          policyRealm: Realm.APP,
          policyRequiresSign: false,
          policyRequiresMfa: false,
        }),
      ),
    ).toBe(true)

    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        adminNativeInput(OTP_VERIFY_ENTRY, {
          policyRequiresSign: false,
          policyRequiresMfa: false,
        }),
      ),
    ).toBe(false)
  })

  it('未命中条目（undefined）一律不跳过', () => {
    expect(
      shouldSkipWalnutAdminAuthCapForOverride({
        ...adminNativeInput(OTP_SEND_ENTRY),
        entry: undefined,
      }),
    ).toBe(false)
  })

  it('signout：策略读失败 / 声明非法 / 浏览器端不跳过；默认 require_cap=true 仍可登出', () => {
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput({ policyReadFailed: true }))).toBe(
      false,
    )
    // signout 只撤 RT、不签发凭据：mobile-app 默认 require_cap=true 不能让登出变成死路
    expect(shouldSkipWalnutAdminAuthCapForOverride(skipInput({ policyRequiresCap: true }))).toBe(
      true,
    )
    expect(
      shouldSkipWalnutAdminAuthCapForOverride(
        skipInput({ policyRequiresCap: true, declaredClientType: ClientType.MOBILE_APP }),
      ),
    ).toBe(true)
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
