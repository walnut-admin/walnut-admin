import type { ErrorKind } from '@walnut/request/types'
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

function resetFailure(
  code: number,
  meta?: Record<string, unknown>,
  kind: ErrorKind = 'step-up',
): MiniAppHttpError {
  return new MiniAppHttpError(code, `reset failed ${code}`, {
    path: SecurityRoutes.SIGN_RESET,
    kind,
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

  it('reset 的瞬态 transport / timeout / canceled / stale-session / code 0 不算恢复需求（不落闸不导航）', () => {
    const transientKinds: ErrorKind[] = ['transport', 'timeout', 'canceled', 'stale-session']
    for (const kind of transientKinds) {
      expect(readSignRecoveryRequirement(resetFailure(0, undefined, kind))).toBeNull()
      expect(readSignRecoveryRequirement(resetFailure(40119, undefined, kind))).toBeNull()
    }
    expect(
      readSignRecoveryRequirement({ code: 0, path: SecurityRoutes.SIGN_RESET, kind: 'transport' }),
    ).toBeNull()
    expect(
      isMiniAppSignRecoveryRequired({
        code: 0,
        path: SecurityRoutes.SIGN_RESET,
        kind: 'transport',
      }),
    ).toBe(false)
    // 业务码仍照常识别（排除的是瞬态 kind，不是正码）。
    expect(readSignRecoveryRequirement(resetFailure(40119))).toMatchObject({
      reason: 'step-up-required',
      code: 40119,
    })
  })

  it('/security/sign/initial 的 40099 旧 proof 失败 → old-key-proof-required；response-signature 不误判', () => {
    const oldProof = new MiniAppHttpError(40099, 'previous private key proof is required', {
      path: SecurityRoutes.SIGN_INITIAL,
      kind: 'request-invalid',
    })
    expect(readSignRecoveryRequirement(oldProof)).toEqual({
      reason: 'old-key-proof-required',
      availableMethods: null,
      code: 40099,
    })
    expect(isMiniAppSignRecoveryRequired(oldProof)).toBe(true)

    // 响应完整性 fail-closed（40099 kind=response-signature）是篡改 / 失配信号，不是旧钥丢失 → 不触发重置。
    const responseSign = new MiniAppHttpError(40099, '响应完整性校验失败，请重试', {
      path: '/system/user/me/profile',
      kind: 'response-signature',
    })
    expect(readSignRecoveryRequirement(responseSign)).toBeNull()
    expect(isMiniAppSignRecoveryRequired(responseSign)).toBe(false)
    expect(
      readSignRecoveryRequirement(
        new MiniAppHttpError(40099, '响应完整性校验失败，请重试', {
          path: SecurityRoutes.SIGN_RESET,
          kind: 'response-signature',
        }),
      ),
    ).toBeNull()
  })
})
