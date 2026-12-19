import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  assertPasswordPolicy,
  normalizePassword,
  PasswordPolicyError,
  validatePasswordPolicy,
} from '../password'

describe('normalizePassword', () => {
  it('nFKC 归一化全角字符与兼容字符', () => {
    expect(normalizePassword('ＡＢＣ１２３')).toBe('ABC123')
    expect(normalizePassword('ﬁle')).toBe('file')
    expect(normalizePassword('plain-password')).toBe('plain-password')
  })

  it('非字符串输入按空串处理', () => {
    expect(normalizePassword(undefined as unknown as string)).toBe('')
  })
})

describe('validatePasswordPolicy', () => {
  it('接受满足长度要求且不等于标识的口令并返回归一化值', () => {
    const result = validatePasswordPolicy('ｐａｓｓｗｏｒｄ123', 'alice')

    expect(result).toEqual({ ok: true, code: null, normalized: 'password123' })
  })

  it.each([
    ['', 'empty'],
    ['   ', 'whitespace'],
    ['short7', 'tooShort'],
    ['a'.repeat(LOGIN_MAX_LENGTH + 1), 'tooLong'],
  ] as const)('拒绝非法口令 %j -> %s', (password, code) => {
    expect(validatePasswordPolicy(password, 'alice')).toMatchObject({ ok: false, code })
  })

  it('长度边界使用 contract 常量', () => {
    expect(validatePasswordPolicy('a'.repeat(LOGIN_MIN_LENGTH - 1)).code).toBe('tooShort')
    expect(validatePasswordPolicy('a'.repeat(LOGIN_MIN_LENGTH)).ok).toBe(true)
    expect(validatePasswordPolicy('a'.repeat(LOGIN_MAX_LENGTH)).ok).toBe(true)
    expect(validatePasswordPolicy('a'.repeat(LOGIN_MAX_LENGTH + 1)).code).toBe('tooLong')
  })

  it('口令不能与账号标识相同（大小写 / 全角归一化后比较）', () => {
    expect(validatePasswordPolicy('ALICE-2026', 'alice-2026')).toMatchObject({
      ok: false,
      code: 'matchesIdentifier',
    })
    expect(validatePasswordPolicy('ＡＬＩＣＥ-２０２６', ' alice-2026 ')).toMatchObject({
      ok: false,
      code: 'matchesIdentifier',
    })
    expect(validatePasswordPolicy('alice-other', 'alice-2026').ok).toBe(true)
  })
})

describe('assertPasswordPolicy', () => {
  it('通过时返回归一化口令', () => {
    expect(assertPasswordPolicy('ｐａｓｓｗｏｒｄ123', 'alice')).toBe('password123')
  })

  it('失败时抛 PasswordPolicyError 且带 code', () => {
    try {
      assertPasswordPolicy('short', 'alice')
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(PasswordPolicyError)
      expect((error as PasswordPolicyError).code).toBe('tooShort')
    }
  })
})
