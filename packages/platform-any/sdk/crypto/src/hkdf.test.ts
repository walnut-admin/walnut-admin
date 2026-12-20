import { Buffer } from 'node:buffer'
import { hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64ToBytesFlexible } from './encoding'
import { hkdfSha256 } from './hkdf'

function hex(text: string): Uint8Array {
  return Uint8Array.from(Buffer.from(text, 'hex'))
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

/**
 * RFC 5869 Appendix A vectors (SHA-256) — independent KAT for the pure-JS HKDF
 * moved from sign-sdk. Also cross-checked against Node `hkdfSync`.
 */
describe('hkdfSha256 — RFC 5869 KAT', () => {
  it('test case 1 (basic, 42 bytes)', () => {
    const okm = hkdfSha256(
      hex('0b'.repeat(22)),
      hex('000102030405060708090a0b0c'),
      hex('f0f1f2f3f4f5f6f7f8f9'),
      42,
    )
    expect(toHex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a' +
        '2d2d0a90cf1a5a4c5db02d56ecc4c5bf' +
        '34007208d5b887185865',
    )
    expect(toHex(okm)).toBe(
      Buffer.from(
        hkdfSync(
          'sha256',
          Buffer.from('0b'.repeat(22), 'hex'),
          Buffer.from('000102030405060708090a0b0c', 'hex'),
          Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex'),
          42,
        ),
      ).toString('hex'),
    )
  })

  it('test case 2 (longer inputs / outputs, 82 bytes)', () => {
    const ikmHex = Array.from({ length: 80 }, (_, index) =>
      index.toString(16).padStart(2, '0'),
    ).join('')
    const saltHex = Array.from({ length: 80 }, (_, index) =>
      (0x60 + index).toString(16).padStart(2, '0'),
    ).join('')
    const infoHex = Array.from({ length: 80 }, (_, index) =>
      (0xb0 + index).toString(16).padStart(2, '0'),
    ).join('')
    const okm = hkdfSha256(hex(ikmHex), hex(saltHex), hex(infoHex), 82)
    expect(toHex(okm)).toBe(
      'b11e398dc80327a1c8e7f78c596a4934' +
        '4f012eda2d4efad8a050cc4c19afa97c' +
        '59045a99cac7827271cb41c65e590e09' +
        'da3275600c2f09b8367793a9aca3db71' +
        'cc30c58179ec3e87c14c01d5c1f3434f' +
        '1d87',
    )
  })

  it('test case 3 (zero-length salt / info, 42 bytes)', () => {
    const okm = hkdfSha256(hex('0b'.repeat(22)), new Uint8Array(0), new Uint8Array(0), 42)
    expect(toHex(okm)).toBe(
      '8da4e775a563c18f715f802a063c5a31' +
        'b8a11f5c5ee1879ec3454e5f3c738d2d' +
        '9d201395faa4b61a96c8',
    )
  })

  it('defaults to 32 bytes; validates length bounds and determinism', () => {
    const ikm = hex('11'.repeat(32))
    const salt = hex('22'.repeat(16))
    const info = new TextEncoder().encode('walnut-hkdf-test')
    expect(hkdfSha256(ikm, salt, info)).toHaveLength(32)
    expect(toHex(hkdfSha256(ikm, salt, info))).toBe(
      Buffer.from(hkdfSync('sha256', ikm, salt, info, 32)).toString('hex'),
    )
    expect(toHex(hkdfSha256(ikm, salt, info, 64))).toBe(
      Buffer.from(hkdfSync('sha256', ikm, salt, info, 64)).toString('hex'),
    )
    expect(toHex(hkdfSha256(ikm, salt, info))).toBe(toHex(hkdfSha256(ikm, salt, info)))
    expect(() => hkdfSha256(ikm, salt, info, 0)).toThrow(RangeError)
    expect(() => hkdfSha256(ikm, salt, info, -1)).toThrow(RangeError)
    expect(() => hkdfSha256(ikm, salt, info, 255 * 32 + 1)).toThrow(RangeError)
    expect(() => hkdfSha256(ikm, salt, info, 1.5)).toThrow(RangeError)
  })
})

/**
 * Lenient decoder moved from sign-sdk `kdf.ts`: accepts URL-safe / standard
 * alphabets, missing padding and whitespace (hosts differ on query strings).
 */
describe('base64ToBytesFlexible', () => {
  it('decodes standard / URL-safe / unpadded / whitespace-wrapped base64 like Node', () => {
    for (const text of ['', 'f', 'fo', 'foo', 'foobar', '你好，walnut 🌰']) {
      const bytes = Buffer.from(text, 'utf8')
      const standard = bytes.toString('base64')
      const urlSafe = bytes.toString('base64url')
      expect(Array.from(base64ToBytesFlexible(standard))).toEqual(Array.from(bytes))
      expect(Array.from(base64ToBytesFlexible(urlSafe))).toEqual(Array.from(bytes))
      expect(Array.from(base64ToBytesFlexible(standard.replace(/=+$/, '')))).toEqual(
        Array.from(bytes),
      )
      expect(
        Array.from(base64ToBytesFlexible(` ${standard.slice(0, 2)}\n${standard.slice(2)} `)),
      ).toEqual(Array.from(bytes))
    }
  })

  it('tolerates non-canonical characters (historic wire behaviour) and rejects non-strings', () => {
    expect(Array.from(base64ToBytesFlexible('Zm9v'))).toEqual(Array.from(Buffer.from('foo')))
    expect(Array.from(base64ToBytesFlexible('Zm9v===trailing'))).toEqual(
      Array.from(Buffer.from('foo')),
    )
    expect(() => base64ToBytesFlexible(123 as unknown as string)).toThrow()
  })
})
