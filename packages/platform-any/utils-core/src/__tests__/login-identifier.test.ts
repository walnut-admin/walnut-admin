import { describe, expect, it } from 'vitest'
import {
  getLoginIdentifierAliases,
  normalizeLoginIdentifier,
  WALNUT_LOGIN_IDENTIFIER_INVALID,
} from '../login-identifier'

describe('normalizeLoginIdentifier · email', () => {
  it('trim + 全小写', () => {
    expect(normalizeLoginIdentifier('email', '  A@X.com ')).toEqual({ ok: true, value: 'a@x.com' })
    expect(normalizeLoginIdentifier('email', 'a@x.com')).toEqual({ ok: true, value: 'a@x.com' })
  })

  it('缺少 @ / 内部空格 / 空串 → INVALID_IDENTIFIER', () => {
    for (const raw of ['', '   ', 'no-at-sign', 'a b@x.com', '@x.com', 'a@']) {
      expect(normalizeLoginIdentifier('email', raw)).toEqual({
        ok: false,
        code: WALNUT_LOGIN_IDENTIFIER_INVALID,
      })
    }
  })

  it('长度 > 254 → INVALID_IDENTIFIER', () => {
    const long = `${'a'.repeat(250)}@x.com`
    expect(long.length).toBeGreaterThan(254)
    expect(normalizeLoginIdentifier('email', long)).toEqual({
      ok: false,
      code: WALNUT_LOGIN_IDENTIFIER_INVALID,
    })
  })

  it('非字符串 → INVALID_IDENTIFIER（不抛错、不回落原值）', () => {
    expect(normalizeLoginIdentifier('email', undefined as unknown as string)).toEqual({
      ok: false,
      code: WALNUT_LOGIN_IDENTIFIER_INVALID,
    })
  })
})

describe('normalizeLoginIdentifier · sms', () => {
  it('+86 / 86 前缀 + 11 位 → 本地 11 位', () => {
    for (const raw of [
      '+8613800138000',
      '+86 138 0013 8000',
      '+86-138-0013-8000',
      '8613800138000',
      '86 13800138000',
      '(138)0013-8000',
      ' 13800138000 ',
    ]) {
      expect(normalizeLoginIdentifier('sms', raw)).toEqual({ ok: true, value: '13800138000' })
    }
  })

  it('其他国际号保留 +digits', () => {
    expect(normalizeLoginIdentifier('sms', '+1 415 555 0100')).toEqual({
      ok: true,
      value: '+14155550100',
    })
    expect(normalizeLoginIdentifier('sms', '00852')).toEqual({
      ok: false,
      code: 'INVALID_IDENTIFIER',
    })
  })

  it('纯数字：11 位本地，其余 6–20 位按 +digits', () => {
    expect(normalizeLoginIdentifier('sms', '13800138000')).toEqual({
      ok: true,
      value: '13800138000',
    })
    expect(normalizeLoginIdentifier('sms', '4155550100')).toEqual({
      ok: true,
      value: '+4155550100',
    })
  })

  it('长度越界 / 非法字符 → INVALID_IDENTIFIER', () => {
    for (const raw of ['', '  ', '12345', '1'.repeat(21), 'abc123', '++8613800138000']) {
      expect(normalizeLoginIdentifier('sms', raw)).toEqual({
        ok: false,
        code: WALNUT_LOGIN_IDENTIFIER_INVALID,
      })
    }
  })
})

describe('getLoginIdentifierAliases', () => {
  it('email：canonical 首位 + 原串 / trim / lower 变体去重', () => {
    expect(getLoginIdentifierAliases('email', ' A@X.com ')).toEqual(['a@x.com', 'A@X.com'])
  })

  it('sms：canonical + 去分隔符 / +86 / 86 / 本地变体', () => {
    const aliases = getLoginIdentifierAliases('sms', '+86 138-0013-8000')

    expect(aliases[0]).toBe('13800138000')
    expect(aliases).toEqual(
      expect.arrayContaining([
        '+86 138-0013-8000',
        '+8613800138000',
        '8613800138000',
        '13800138000',
      ]),
    )
    expect(new Set(aliases).size).toBe(aliases.length)
  })

  it('非法输入返回空集合（调用方按 40099 处理，不落缓存不建号）', () => {
    expect(getLoginIdentifierAliases('email', 'bad')).toEqual([])
    expect(getLoginIdentifierAliases('sms', '12')).toEqual([])
  })

  it('变体数量有上限（异常输入不放大查找面）', () => {
    expect(getLoginIdentifierAliases('email', 'a@x.com').length).toBeLessThanOrEqual(10)
    expect(getLoginIdentifierAliases('sms', '+14155550100').length).toBeLessThanOrEqual(10)
  })
})
