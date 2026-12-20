import { SecurityRoutes } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import {
  canUseInlineTotp,
  isMiniAppSignRecoveryRequired,
  readAvailableResetMethods,
  readSignRecoveryRequirement,
  requirementFromSignResetFailure,
} from './sign-recovery'

/**
 * R2-B 恢复判定（miniapp）：只有 reset 端点自己的失败码 / old-key-proof-required 才算
 * 「需要用户恢复」；普通 40119（step-up）不能误判；availableMethods 原样归一。
 */

function resetFailure(code: number, meta?: Record<string, unknown>): MiniAppHttpError {
  return new MiniAppHttpError(code, `reset failed ${code}`, {
    path: SecurityRoutes.SIGN_RESET,
    kind: 'step-up',
    ...(meta === undefined ? {} : { meta }),
  })
}

describe('sign-recovery（miniapp）：reset 失败 → 恢复需求', () => {
  it('40119（带 meta.availableMethods）→ step-up-required；未带 meta → null（未知，可尝试 TOTP）', () => {
    expect(
      readSignRecoveryRequirement(
        resetFailure(40119, { availableMethods: ['mfa', 'sms', 'unknown'] }),
      ),
    ).toEqual({ reason: 'step-up-required', availableMethods: ['mfa', 'sms'], code: 40119 })
    expect(readSignRecoveryRequirement(resetFailure(40119))).toEqual({
      reason: 'step-up-required',
      availableMethods: null,
      code: 40119,
    })
  })

  it('40000 → 无可用高敏方式；42900 → 限流；会话 / 设备绑定类 → session-invalid；其它 → reset-rejected', () => {
    expect(readSignRecoveryRequirement(resetFailure(40000))).toEqual({
      reason: 'no-verify-method',
      availableMethods: [],
      code: 40000,
    })
    expect(readSignRecoveryRequirement(resetFailure(42900))).toMatchObject({
      reason: 'rate-limited',
      code: 42900,
    })
    for (const code of [40101, 40102, 40109, 40112, 40113, 40121, 40122, 40605]) {
      expect(readSignRecoveryRequirement(resetFailure(code))).toMatchObject({
        reason: 'session-invalid',
        code,
      })
    }
    expect(readSignRecoveryRequirement(resetFailure(40099))).toMatchObject({
      reason: 'reset-rejected',
      code: 40099,
    })
  })

  it('别处的 40119（普通 step-up）不误判；cause 链可穿透（prepare 包装）', () => {
    const other = new MiniAppHttpError(40119, '敏感操作需要确认', {
      path: '/system/user/me/profile',
      kind: 'step-up',
      meta: { availableMethods: ['mfa'] },
    })
    expect(readSignRecoveryRequirement(other)).toBeNull()
    expect(isMiniAppSignRecoveryRequired(other)).toBe(false)

    const wrapped = new Error('prepare failed')
    ;(wrapped as { cause?: unknown }).cause = {
      cause: resetFailure(40119, { availableMethods: ['mfa'] }),
    }
    expect(readSignRecoveryRequirement(wrapped)).toEqual({
      reason: 'step-up-required',
      availableMethods: ['mfa'],
      code: 40119,
    })
    expect(
      readSignRecoveryRequirement(
        Object.assign(new Error('old'), { code: 'old-key-proof-required' }),
      ),
    ).toEqual({ reason: 'old-key-proof-required', availableMethods: null, code: null })
    expect(isMiniAppSignRecoveryRequired(new Error('network down'))).toBe(false)
    expect(isMiniAppSignRecoveryRequired(null)).toBe(false)
  })

  it('readAvailableResetMethods / canUseInlineTotp：未知允许尝试，明确无 mfa 则不允许', () => {
    expect(readAvailableResetMethods(undefined)).toBeNull()
    expect(readAvailableResetMethods({ availableMethods: 'mfa' })).toBeNull()
    expect(readAvailableResetMethods({ availableMethods: ['mfa', 'mfa', 'email'] })).toEqual([
      'mfa',
      'email',
    ])
    expect(canUseInlineTotp(null)).toBe(true)
    expect(canUseInlineTotp(requirementFromSignResetFailure(40119))).toBe(true)
    expect(
      canUseInlineTotp(requirementFromSignResetFailure(40119, { availableMethods: ['mfa'] })),
    ).toBe(true)
    expect(
      canUseInlineTotp(requirementFromSignResetFailure(40119, { availableMethods: ['sms'] })),
    ).toBe(false)
    expect(canUseInlineTotp(requirementFromSignResetFailure(40000))).toBe(false)
  })
})
