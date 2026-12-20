import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { base64UrlToBytes, bytesToBase64Url } from './encoding'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  concatBytes,
  CryptoError,
  utf8ToBytes,
} from './index'

describe('encoding — UTF-8', () => {
  it('roundtrips ASCII / Chinese / emoji / empty', () => {
    for (const text of ['', 'walnut', '你好，walnut 🌰', 'a\u0000b']) {
      expect(bytesToUtf8(utf8ToBytes(text))).toBe(text)
    }
  })

  it('encodes UTF-8 bytes identical to Node Buffer', () => {
    const text = '单元测试-🔐'
    expect(Array.from(utf8ToBytes(text))).toEqual(Array.from(Buffer.from(text, 'utf8')))
  })
})

describe('encoding — standard Base64 (v1 wire)', () => {
  it('matches RFC 4648 vectors', () => {
    const vectors: Array<[string, string]> = [
      ['', ''],
      ['f', 'Zg=='],
      ['fo', 'Zm8='],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg=='],
      ['fooba', 'Zm9vYmE='],
      ['foobar', 'Zm9vYmFy'],
    ]
    for (const [text, expected] of vectors) {
      expect(bytesToBase64(utf8ToBytes(text))).toBe(expected)
      expect(bytesToUtf8(base64ToBytes(expected))).toBe(text)
      expect(bytesToBase64(utf8ToBytes(text))).toBe(Buffer.from(text, 'utf8').toString('base64'))
    }
  })

  it('roundtrips every byte value and matches Node Buffer', () => {
    const bytes = new Uint8Array(256).map((_, index) => index)
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes))
  })

  it('rejects non-canonical / malformed base64 with typed invalid-input', () => {
    for (const bad of [
      'A',
      'AA',
      'AAA',
      'AA=A',
      'A===',
      '====',
      '****',
      'AA-_',
      'AA==\n',
      ' AA==',
    ]) {
      expect(() => base64ToBytes(bad), bad).toThrowError(CryptoError)
      try {
        base64ToBytes(bad)
      } catch (error) {
        expect((error as CryptoError).code).toBe('invalid-input')
      }
    }
  })

  it('concatenates byte arrays', () => {
    expect(
      Array.from(concatBytes(new Uint8Array([1, 2]), new Uint8Array([]), new Uint8Array([3]))),
    ).toEqual([1, 2, 3])
  })
})

describe('encoding — URL-safe Base64 without padding (P-256 wire)', () => {
  it('matches RFC 4648 §5 vectors and Node base64url', () => {
    const vectors: Array<[string, string]> = [
      ['', ''],
      ['f', 'Zg'],
      ['fo', 'Zm8'],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg'],
      ['fooba', 'Zm9vYmE'],
      ['foobar', 'Zm9vYmFy'],
    ]
    for (const [text, expected] of vectors) {
      expect(bytesToBase64Url(utf8ToBytes(text))).toBe(expected)
      expect(bytesToUtf8(base64UrlToBytes(expected))).toBe(text)
      expect(bytesToBase64Url(utf8ToBytes(text))).toBe(
        Buffer.from(text, 'utf8').toString('base64url'),
      )
    }
    // URL-safe alphabet + no padding.
    expect(bytesToBase64Url(new Uint8Array([0xfb, 0xff]))).toBe('-_8')
    expect(base64UrlToBytes('-_8')).toEqual(new Uint8Array([0xfb, 0xff]))
  })

  it('roundtrips the 91-byte golden SPKI and 64-byte signatures', () => {
    const spki = new Uint8Array(91).map((_, index) => (index * 7 + 3) % 256)
    const encoded = bytesToBase64Url(spki)
    expect(encoded).not.toContain('=')
    expect(encoded).toMatch(/^[\w-]+$/)
    expect(Array.from(base64UrlToBytes(encoded))).toEqual(Array.from(spki))
    expect(encoded.length).toBe(122)

    const signature = new Uint8Array(64).map((_, index) => 255 - index)
    expect(bytesToBase64Url(signature).length).toBe(86)
    expect(Array.from(base64UrlToBytes(bytesToBase64Url(signature)))).toEqual(Array.from(signature))
  })

  it('strictly rejects padding, standard alphabet, whitespace and non-canonical trailing bits', () => {
    for (const bad of [
      'Zg==',
      'Zg=',
      'Zm8=',
      'AA+/',
      'AA-_=',
      'AA +',
      ' AA',
      'AA\n',
      'A',
      'AAAAA',
      '****',
      'AAA=', // padding of a 4-char group
      'AB', // non-canonical: same byte as 'AA' but low trailing bits set
      'Zm9vYh', // non-canonical trailing bits for 4-byte input
    ]) {
      expect(() => base64UrlToBytes(bad), bad).toThrowError(CryptoError)
      try {
        base64UrlToBytes(bad)
      } catch (error) {
        expect((error as CryptoError).code, bad).toBe('invalid-input')
      }
    }
    expect(base64UrlToBytes('AA')).toEqual(new Uint8Array([0]))
    expect(base64UrlToBytes('AAA')).toEqual(new Uint8Array([0, 0]))
    expect(base64UrlToBytes('AAAA')).toEqual(new Uint8Array([0, 0, 0]))
  })
})
