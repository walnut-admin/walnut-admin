import type { MeMfaStatus } from '@walnut/api-types'
import { describe, expect, it, vi } from 'vitest'
import {
  canBindWebauthn,
  getTotpActions,
  isReadOnlyMfaUser,
  runConfirmedMfaAction,
} from '../mfa-actions'

function status(overrides: Partial<MeMfaStatus> = {}): MeMfaStatus {
  return {
    totp: { status: false, verified: false },
    webauthn: { status: false, verified: false },
    ...overrides,
  }
}

function ctx(overrides: Partial<Parameters<typeof getTotpActions>[0]> = {}) {
  return {
    status: status(),
    visitorOnly: false,
    canUpdateTotpStatus: true,
    ...overrides,
  }
}

describe('mfa 动作可用性', () => {
  it('visitor-only 不暴露任何 MFA 写动作', () => {
    const context = ctx({
      visitorOnly: true,
      status: status({
        totp: { status: true, verified: true },
        webauthn: { status: true, verified: true },
      }),
    })

    expect(isReadOnlyMfaUser(true)).toBe(true)
    expect(getTotpActions(context)).toEqual([])
    expect(canBindWebauthn(context)).toBe(false)
  })

  it('未绑定 TOTP：只给 bind，不出现 toggle/rebind/unbind', () => {
    expect(getTotpActions(ctx())).toEqual(['bind'])
  })

  it('已绑定 TOTP + 有 updateStatus 权限：toggle/rebind/unbind；无权限时隐藏 toggle', () => {
    const context = ctx({ status: status({ totp: { status: true, verified: true } }) })

    expect(getTotpActions(context)).toEqual(['toggle', 'rebind', 'unbind'])
    expect(getTotpActions({ ...context, canUpdateTotpStatus: false })).toEqual(['rebind', 'unbind'])
  })

  it('webAuthn 仅在未绑定且非 visitor 时可绑定（无 list/unbind 端点）', () => {
    expect(canBindWebauthn(ctx())).toBe(true)
    expect(
      canBindWebauthn(ctx({ status: status({ webauthn: { status: true, verified: true } }) })),
    ).toBe(false)
  })
})

describe('需确认的 MFA 动作骨架', () => {
  it('取消确认时不执行 action / onSuccess', async () => {
    const action = vi.fn(async () => true)
    const onSuccess = vi.fn()

    const res = await runConfirmedMfaAction({
      confirm: vi.fn(async () => false),
      action,
      onSuccess,
    })

    expect(res).toBe('cancelled')
    expect(action).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('确认后按序执行 action → onSuccess', async () => {
    const calls: string[] = []
    const action = vi.fn(async () => {
      calls.push('action')
      return true
    })
    const onSuccess = vi.fn(async () => {
      calls.push('onSuccess')
    })

    const res = await runConfirmedMfaAction({
      confirm: vi.fn(async () => {
        calls.push('confirm')
        return true
      }),
      action,
      onSuccess,
    })

    expect(res).toBe('done')
    expect(calls).toEqual(['confirm', 'action', 'onSuccess'])
  })

  it('action 失败时原样抛出且不触发 onSuccess', async () => {
    const onSuccess = vi.fn()

    await expect(
      runConfirmedMfaAction({
        confirm: vi.fn(async () => true),
        action: vi.fn(async () => {
          throw new Error('unbind failed')
        }),
        onSuccess,
      }),
    ).rejects.toThrow('unbind failed')
    expect(onSuccess).not.toHaveBeenCalled()
  })
})
