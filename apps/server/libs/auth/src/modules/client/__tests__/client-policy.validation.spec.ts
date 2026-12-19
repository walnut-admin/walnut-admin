import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import {
  ClientType,
  ClientTypeList,
  createDefaultClientPolicy,
  LoginChannel,
  RealmList,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { validateClientPolicyCandidate } from '../client-policy.validation'

/** 跨字段校验：返回点名字段的 issue 列表（service 合成 40099） */
function candidate(patch: Partial<IWalnutAdminClientPolicy> = {}): IWalnutAdminClientPolicy {
  return { ...createDefaultClientPolicy('admin', ClientType.ADMIN_WEB), ...patch }
}

describe('validateClientPolicyCandidate：单字段边界', () => {
  it('合法默认值 → 无 issue', () => {
    expect(validateClientPolicyCandidate(candidate())).toEqual([])
  })

  it('maxSessions 边界：1 / 100 合法；0 / 101 / 非整数非法', () => {
    expect(validateClientPolicyCandidate(candidate({ maxSessions: 1 }))).toEqual([])
    expect(validateClientPolicyCandidate(candidate({ maxSessions: 100 }))).toEqual([])

    for (const value of [0, 101, 1.5, Number.NaN]) {
      const issues = validateClientPolicyCandidate(candidate({ maxSessions: value }))
      expect(
        issues.some((issue) => issue.field === 'maxSessions'),
        String(value),
      ).toBe(true)
    }
  })

  it('absoluteTtlSeconds：null / 60 / 365 天合法；0 / 59 / 365 天+1 / 非整数非法', () => {
    expect(validateClientPolicyCandidate(candidate({ absoluteTtlSeconds: null }))).toEqual([])
    expect(validateClientPolicyCandidate(candidate({ absoluteTtlSeconds: 60 }))).toEqual([])
    expect(
      validateClientPolicyCandidate(candidate({ absoluteTtlSeconds: 365 * 24 * 60 * 60 })),
    ).toEqual([])

    for (const value of [0, -1, 59, 365 * 24 * 60 * 60 + 1, 1.5]) {
      const issues = validateClientPolicyCandidate(candidate({ absoluteTtlSeconds: value }))
      expect(
        issues.some((issue) => issue.field === 'absoluteTtlSeconds'),
        String(value),
      ).toBe(true)
    }
  })

  it('onNewLogin=allow 且 maxSessions=1 → issue', () => {
    const issues = validateClientPolicyCandidate(candidate({ onNewLogin: 'allow', maxSessions: 1 }))
    expect(issues.some((issue) => issue.field === 'onNewLogin')).toBe(true)
  })

  it('status=true 时 requireDevice / requireSign 必须为 true；status=false 豁免', () => {
    const active = validateClientPolicyCandidate(candidate({ status: true, requireDevice: false }))
    expect(active.some((issue) => issue.field === 'requireDevice')).toBe(true)

    expect(
      validateClientPolicyCandidate(candidate({ status: true, requireSign: false })),
    ).not.toEqual([])

    expect(
      validateClientPolicyCandidate(
        candidate({ status: false, requireDevice: false, requireSign: false }),
      ),
    ).toEqual([])
  })

  // F-05 安全下限：启用端不允许通过任何 realm × clientType 组合降级 device/sign。
  it('所有 realm × clientType：status=true 均拒写 requireDevice=false / requireSign=false', () => {
    for (const realm of RealmList) {
      for (const clientType of ClientTypeList) {
        const active = { ...createDefaultClientPolicy(realm, clientType), status: true }

        const deviceIssues = validateClientPolicyCandidate({ ...active, requireDevice: false })
        expect(
          deviceIssues.some((issue) => issue.field === 'requireDevice'),
          `${realm}:${clientType} requireDevice`,
        ).toBe(true)

        const signIssues = validateClientPolicyCandidate({ ...active, requireSign: false })
        expect(
          signIssues.some((issue) => issue.field === 'requireSign'),
          `${realm}:${clientType} requireSign`,
        ).toBe(true)
      }
    }
  })

  it('admin 原生载体 status=true 时 requireMfa=false → issue；admin-web / 停用端豁免', () => {
    const adminNative = createDefaultClientPolicy('admin', ClientType.MINIAPP)
    const issues = validateClientPolicyCandidate({ ...adminNative, requireMfa: false })
    expect(issues.some((issue) => issue.field === 'requireMfa')).toBe(true)

    // admin-web 保持既有档位（requireMfa 默认 false，不属于 floor 范围）
    expect(validateClientPolicyCandidate(candidate({ requireMfa: false }))).toEqual([])

    // 停用端允许降档
    expect(
      validateClientPolicyCandidate({ ...adminNative, status: false, requireMfa: false }),
    ).toEqual([])
  })

  it('非法枚举 → issue（service 的第二道）', () => {
    const issues = validateClientPolicyCandidate(
      candidate({
        onNewLogin: 'sometimes' as never,
        replaceScope: 'galaxy' as never,
      }),
    )
    expect(issues.some((issue) => issue.field === 'onNewLogin')).toBe(true)
  })

  it('allowedLoginChannels：合法枚举数组通过；重复 / 非枚举 / 静态不允许的通道 → issue', () => {
    expect(
      validateClientPolicyCandidate(candidate({ allowedLoginChannels: [LoginChannel.OTP] })),
    ).toEqual([])

    const duplicate = validateClientPolicyCandidate(
      candidate({
        allowedLoginChannels: [LoginChannel.OTP, LoginChannel.OTP] as never,
      }),
    )
    expect(duplicate.some((issue) => issue.field === 'allowedLoginChannels')).toBe(true)

    const bogus = validateClientPolicyCandidate(
      candidate({ allowedLoginChannels: ['bogus' as never] }),
    )
    expect(bogus.some((issue) => issue.field === 'allowedLoginChannels')).toBe(true)

    // WECHAT 只允许 app realm / miniapp；admin-web admin 上声明应被拒
    const notStatic = validateClientPolicyCandidate(
      candidate({ allowedLoginChannels: [LoginChannel.WECHAT] }),
    )
    expect(notStatic.some((issue) => issue.field === 'allowedLoginChannels')).toBe(true)
  })

  it('admin realm requireMfaSetup：status=true 不许 false；停用端可豁免', () => {
    const active = validateClientPolicyCandidate(candidate({ requireMfaSetup: false }))
    expect(active.some((issue) => issue.field === 'requireMfaSetup')).toBe(true)

    expect(
      validateClientPolicyCandidate(candidate({ status: false, requireMfaSetup: false })),
    ).toEqual([])
  })

  it('requireCap=false 允许（标准 CAP 灰度 / 回滚）：desktop / mobile-app 启用态也合法', () => {
    for (const [realm, clientType] of [
      ['admin', ClientType.ADMIN_DESKTOP],
      ['app', ClientType.ADMIN_DESKTOP],
      ['admin', ClientType.MOBILE_APP],
      ['app', ClientType.MOBILE_APP],
    ] as const) {
      const base = createDefaultClientPolicy(realm, clientType)
      expect(base.requireCap, `${realm}:${clientType}`).toBe(true)
      expect(validateClientPolicyCandidate({ ...base, requireCap: false })).toEqual([])
    }
  })
})
