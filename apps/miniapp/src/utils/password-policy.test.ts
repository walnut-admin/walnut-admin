import { describe, expect, it } from 'vitest'
import {
  assertPasswordPolicy,
  normalizePassword,
  PasswordPolicyError,
  validateLoginPassword,
  validatePasswordPolicy,
} from './password-policy'

describe('password-policy（NFKC / 8..80 / 不等于标识）', () => {
  it('normalizePassword 做 NFKC（全角 / 连字归一）', () => {
    expect(normalizePassword('ＡＢＣ１２３')).toBe('ABC123')
    expect(normalizePassword('ﬁle')).toBe('file')
    expect(normalizePassword(undefined as unknown as string)).toBe('')
  })

  it('登录口令只要求非空 / 非纯空白；策略口令 8..80 且不能等于标识', () => {
    expect(validateLoginPassword('x')).toBe(true)
    expect(validateLoginPassword('   ')).toBe(false)

    expect(validatePasswordPolicy('ｐａｓｓｗｏｒｄ123', 'alice')).toMatchObject({
      ok: true,
      code: null,
      normalized: 'password123',
    })
    expect(validatePasswordPolicy('', 'alice').code).toBe('empty')
    expect(validatePasswordPolicy('        ', 'alice').code).toBe('whitespace')
    expect(validatePasswordPolicy('short', 'alice').code).toBe('tooShort')
    expect(validatePasswordPolicy('a'.repeat(81), 'alice').code).toBe('tooLong')
    expect(validatePasswordPolicy('ALICE-2026', 'alice-2026')).toMatchObject({
      ok: false,
      code: 'matchesIdentifier',
    })
    expect(validatePasswordPolicy('ＡＬＩＣＥ－２０２６', ' alice-2026 ')).toMatchObject({
      ok: false,
      code: 'matchesIdentifier',
    })
    expect(validatePasswordPolicy('alice-other', 'alice-2026').ok).toBe(true)
  })

  it('assertPasswordPolicy 返回归一化值；不合规抛 PasswordPolicyError', () => {
    expect(assertPasswordPolicy('ｐａｓｓｗｏｒｄ123', 'alice')).toBe('password123')
    expect(() => assertPasswordPolicy('short', 'alice')).toThrow(PasswordPolicyError)
    try {
      assertPasswordPolicy('short', 'alice')
    } catch (error) {
      expect(error).toMatchObject({ name: 'PasswordPolicyError', code: 'tooShort' })
    }
  })
})
