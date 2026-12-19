import { describe, expect, it } from 'vitest'
import { parseSensitiveChallenge } from './sensitive-challenge'

describe('40119 挑战描述符解析（共享运行期校验）', () => {
  it('完整 meta → 描述符（服务端词表原样保留，过滤未知 / 重复方法）', () => {
    expect(
      parseSensitiveChallenge({
        needsVerification: true,
        level: 'account_critical',
        operationType: 'identity_manage',
        challengeId: 'sc_abcdefghijklmnopqrstuv',
        reason: 'ticket_missing',
        availableMethods: ['mfa', 'sms', 'mfa', 'bogus', 123],
        preferredMethod: 'mfa',
        remainingSeconds: 300,
      }),
    ).toEqual({
      needsVerification: true,
      level: 'account_critical',
      operationType: 'identity_manage',
      challengeId: 'sc_abcdefghijklmnopqrstuv',
      reason: 'ticket_missing',
      availableMethods: ['mfa', 'sms'],
      preferredMethod: 'mfa',
      remainingSeconds: 300,
    })
  })

  it('缺少 / 非法 level 或 operationType → null（不弹无法完成的 step-up）', () => {
    expect(parseSensitiveChallenge(undefined)).toBeNull()
    expect(parseSensitiveChallenge(null)).toBeNull()
    expect(parseSensitiveChallenge('x')).toBeNull()
    expect(parseSensitiveChallenge({ operationType: 'password_change' })).toBeNull()
    expect(parseSensitiveChallenge({ level: 'account_critical' })).toBeNull()
    expect(parseSensitiveChallenge({ level: 'high', operationType: 'password_change' })).toBeNull()
    expect(parseSensitiveChallenge({ level: 'account_critical', operationType: 'nope' })).toBeNull()
  })

  it('availableMethods 缺失 / 非数组 → 空数组；未知 preferredMethod / 负 remainingSeconds 忽略', () => {
    const minimal = parseSensitiveChallenge({
      level: 'basic',
      operationType: 'email_change',
      availableMethods: 'sms',
      preferredMethod: 'webauthn',
      remainingSeconds: -1,
      needsVerification: 'yes',
    })
    expect(minimal).toEqual({
      level: 'basic',
      operationType: 'email_change',
      availableMethods: [],
    })
  })

  it('四种服务端验证方式全部识别（password / sms / email / mfa）', () => {
    const parsed = parseSensitiveChallenge({
      level: 'admin_critical',
      operationType: 'user_admin_manage',
      availableMethods: ['password', 'sms', 'email', 'mfa'],
    })
    expect(parsed?.availableMethods).toEqual(['password', 'sms', 'email', 'mfa'])
  })

  it('challengeId / reason 可选解析：缺失不丢弃描述符；非字符串忽略', () => {
    const without = parseSensitiveChallenge({
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
    })
    expect(without).toEqual({
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
    })

    const withValues = parseSensitiveChallenge({
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
      challengeId: 'sc_abc',
      reason: 'ticket_replayed',
    })
    expect(withValues?.challengeId).toBe('sc_abc')
    expect(withValues?.reason).toBe('ticket_replayed')
  })
})
