import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import { SecurityRoutes } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { FetchHttpError } from '@/http/errors'
import { describeSignRecoveryError, resolveSignRecoveryMode } from './sign-recovery-flow'

/**
 * 恢复页状态机（mobile-app）：40119→MFA；无可用 MFA / 限流 / 会话失效→重新登录；
 * 直接进入（null）→先尝试 `reset {}`；错误文案按服务端码给可操作提示。
 */
describe('sign-recovery-flow（mobile-app）', () => {
  it('resolveSignRecoveryMode：null / 旧 proof → attempt；40119 含 mfa → mfa；无 mfa → relogin', () => {
    expect(resolveSignRecoveryMode(null)).toBe('attempt')
    expect(
      resolveSignRecoveryMode({
        reason: 'old-key-proof-required',
        availableMethods: null,
        code: null,
      }),
    ).toBe('attempt')
    expect(
      resolveSignRecoveryMode({
        reason: 'step-up-required',
        availableMethods: ['mfa'],
        code: 40119,
      }),
    ).toBe('mfa')
    expect(
      resolveSignRecoveryMode({
        reason: 'step-up-required',
        availableMethods: null,
        code: 40119,
      }),
    ).toBe('mfa')
    expect(
      resolveSignRecoveryMode({
        reason: 'step-up-required',
        availableMethods: ['sms'],
        code: 40119,
      }),
    ).toBe('relogin')
    expect(
      resolveSignRecoveryMode({
        reason: 'no-verify-method',
        availableMethods: [],
        code: 40000,
      }),
    ).toBe('relogin')
    expect(
      resolveSignRecoveryMode({ reason: 'rate-limited', availableMethods: null, code: 42900 }),
    ).toBe('relogin')
    expect(
      resolveSignRecoveryMode({
        reason: 'session-invalid',
        availableMethods: null,
        code: 40101,
      }),
    ).toBe('relogin')
    expect(
      resolveSignRecoveryMode({
        reason: 'reset-rejected',
        availableMethods: ['mfa'],
        code: 40099,
      }),
    ).toBe('mfa')
  })

  it('describeSignRecoveryError：按业务码给可操作提示，未知错误不泄露原始技术文案', () => {
    const at = (code: number) =>
      new FetchHttpError(code, `raw ${code}`, { path: SecurityRoutes.SIGN_RESET })
    expect(describeSignRecoveryError(at(40000))).toContain('验证码不正确')
    expect(describeSignRecoveryError(at(40119))).toContain('MFA 验证')
    expect(describeSignRecoveryError(at(42900))).toContain('过于频繁')
    expect(describeSignRecoveryError(at(40099))).toContain('重新操作')
    for (const code of [40101, 40102, 40109, 40112, 40113, 40121, 40122, 40605]) {
      expect(describeSignRecoveryError(at(code))).toContain('退出后重新登录')
    }
    const unknown = describeSignRecoveryError(new Error('socket hang up'))
    expect(unknown).toBe('重置失败，请稍后重试')
    expect(unknown).not.toContain('socket')
  })

  it('cause 链上的业务码也能识别', () => {
    const wrapped = { cause: { cause: new FetchHttpError(42900, 'too many', {}) } }
    expect(describeSignRecoveryError(wrapped)).toContain('过于频繁')
    const requirement: SignRecoveryRequirement = {
      reason: 'reset-rejected',
      availableMethods: null,
      code: 40099,
    }
    expect(requirement.reason).toBe('reset-rejected')
  })
})
