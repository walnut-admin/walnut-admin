import { describe, expect, it, vi } from 'vitest'
import { generateNonce, generateSignNonce, isValidSignNonce, SIGN_NONCE_PATTERN } from './protocol'

describe('generateSignNonce（native 会话口径）', () => {
  it('固定时间戳 → 16 hex 时间戳 + 16 hex 随机，恒为 32 位小写 hex', () => {
    const timestamp = 1_760_000_000_000
    const timePart = timestamp.toString(16).padStart(16, '0')

    for (let index = 0; index < 20; index += 1) {
      const nonce = generateSignNonce(timestamp)
      expect(nonce).toMatch(/^[0-9a-f]{32}$/)
      expect(nonce.startsWith(timePart)).toBe(true)
    }
  })

  it('同一时间戳连续调用不重复（随机段）', () => {
    const timestamp = 1_760_000_000_000
    const values = new Set(Array.from({ length: 50 }, () => generateSignNonce(timestamp)))
    expect(values.size).toBe(50)
  })

  it('无 getRandomValues 时用两次 32 位随机拼 16 hex，总长仍为 32', () => {
    vi.stubGlobal('crypto', {})

    for (let index = 0; index < 20; index += 1) {
      expect(generateSignNonce(1_760_000_000_000)).toMatch(/^[0-9a-f]{32}$/)
    }
  })
})

describe('generateNonce（浏览器 admin 口径）', () => {
  it('恒为 32 位小写 hex，且连续调用不重复', () => {
    const values = new Set(Array.from({ length: 50 }, () => generateNonce()))
    expect(values.size).toBe(50)
    for (const value of values) expect(value).toMatch(/^[0-9a-f]{32}$/)
  })

  it('无 WebCrypto 时仍能生成 32 位十六进制', () => {
    vi.stubGlobal('crypto', {})
    expect(generateNonce()).toMatch(/^[0-9a-f]{32}$/)
  })
})

describe('isValidSignNonce', () => {
  it('接受 32 位 hex（大小写不敏感），拒绝长度 / 字符 / 非字符串错误形态', () => {
    expect(isValidSignNonce('0123456789abcdef0123456789abcdef')).toBe(true)
    expect(isValidSignNonce('ABCDEF0123456789ABCDEF0123456789')).toBe(true)
    expect(isValidSignNonce('abc')).toBe(false)
    expect(isValidSignNonce('z'.repeat(32))).toBe(false)
    expect(isValidSignNonce(`${'a'.repeat(31)}-`)).toBe(false)
    expect(SIGN_NONCE_PATTERN.test('a'.repeat(32))).toBe(true)
  })
})
