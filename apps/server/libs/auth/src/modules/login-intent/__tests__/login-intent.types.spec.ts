import type { ILoginIntentFailureReason } from '../login-intent.types'
import { describe, expect, it } from 'vitest'
import {
  getLoginIntentRef,
  hashLoginIntentHandle,
  isTerminalLoginIntentState,
  LoginIntentFailureReason,
  LoginIntentKind,
  LoginIntentState,
  resolveLoginIntentFailureCode,
} from '../login-intent.types'

/**
 * 契约面：失败原因 → 40050–40066 的映射、终态集合、摘要 / intentRef。
 * 这些是端点层直接消费的接口缝，不能各自手抄码表。
 */
describe('loginIntent 类型契约', () => {
  it('终态集合：CONSUMED / DENIED / CANCELLED / EXPIRED 不可再迁移', () => {
    const terminal = [
      LoginIntentState.CONSUMED,
      LoginIntentState.DENIED,
      LoginIntentState.CANCELLED,
      LoginIntentState.EXPIRED,
    ]
    const active = [
      LoginIntentState.PENDING,
      LoginIntentState.ATTACHED,
      LoginIntentState.APPROVED,
      LoginIntentState.CONSUMING,
    ]

    for (const state of terminal) {
      expect(isTerminalLoginIntentState(state)).toBe(true)
    }
    for (const state of active) {
      expect(isTerminalLoginIntentState(state)).toBe(false)
    }
  })

  it('qr 失败码：40050–40057 / 40055 预留；realm 不匹配归 40054', () => {
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.INVALID),
    ).toBe(40050)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.EXPIRED),
    ).toBe(40051)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.STATE_CONFLICT),
    ).toBe(40052)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.ALREADY_ATTACHED),
    ).toBe(40053)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.ATTACH_MISMATCH),
    ).toBe(40054)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.EXCHANGE_INVALID),
    ).toBe(40055)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.DEVICE_MISMATCH),
    ).toBe(40056)
    expect(resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.LIMIT)).toBe(
      40057,
    )
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.REALM_MISMATCH),
    ).toBe(40054)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.QR, LoginIntentFailureReason.LEASE_LOST),
    ).toBe(40052)
  })

  it('device 失败码：统一 40060 / 40062 / 40063，不泄露细分原因', () => {
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.DEVICE, LoginIntentFailureReason.INVALID),
    ).toBe(40060)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.DEVICE, LoginIntentFailureReason.EXPIRED),
    ).toBe(40061)
    expect(
      resolveLoginIntentFailureCode(
        LoginIntentKind.DEVICE,
        LoginIntentFailureReason.STATE_CONFLICT,
      ),
    ).toBe(40062)
    expect(
      resolveLoginIntentFailureCode(
        LoginIntentKind.DEVICE,
        LoginIntentFailureReason.ALREADY_ATTACHED,
      ),
    ).toBe(40063)
    expect(
      resolveLoginIntentFailureCode(
        LoginIntentKind.DEVICE,
        LoginIntentFailureReason.ATTACH_MISMATCH,
      ),
    ).toBe(40063)
    expect(
      resolveLoginIntentFailureCode(
        LoginIntentKind.DEVICE,
        LoginIntentFailureReason.DEVICE_MISMATCH,
      ),
    ).toBe(40060)
    expect(
      resolveLoginIntentFailureCode(
        LoginIntentKind.DEVICE,
        LoginIntentFailureReason.EXCHANGE_INVALID,
      ),
    ).toBe(40060)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.DEVICE, LoginIntentFailureReason.LIMIT),
    ).toBe(40063)
    expect(
      resolveLoginIntentFailureCode(
        LoginIntentKind.DEVICE,
        LoginIntentFailureReason.REALM_MISMATCH,
      ),
    ).toBe(40062)
    expect(
      resolveLoginIntentFailureCode(LoginIntentKind.DEVICE, LoginIntentFailureReason.LEASE_LOST),
    ).toBe(40062)
  })

  it('每个失败原因在两端都有映射（穷尽 Record，新增原因必须先补码表）', () => {
    const reasons = Object.values(LoginIntentFailureReason) as ILoginIntentFailureReason[]
    for (const reason of reasons) {
      expect(resolveLoginIntentFailureCode(LoginIntentKind.QR, reason)).toBeTypeOf('number')
      expect(resolveLoginIntentFailureCode(LoginIntentKind.DEVICE, reason)).toBeTypeOf('number')
    }
  })

  it('idHash = sha256(handle) 十六进制；intentRef 是前 12 位，不是票据', () => {
    const handle = 'ticket-or-intent-id'
    const hash = hashLoginIntentHandle(handle)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hash).not.toContain(handle)
    expect(getLoginIntentRef(hash)).toHaveLength(12)
    expect(getLoginIntentRef(hash)).toBe(hash.slice(0, 12))
  })
})
