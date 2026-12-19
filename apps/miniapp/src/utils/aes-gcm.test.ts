import { describe, expect, it } from 'vitest'
import { aesGcmDecrypt, aesGcmEncrypt, aesGcmOpenParts, aesGcmSealParts } from './aes-gcm'

/**
 * 固定向量由 Node `crypto.createCipheriv('aes-256-gcm')` 生成（见注释 key/iv/明文），
 * 期望值是 Node 产出的 `base64(iv(12) || ciphertext || tag(16))`；不 import node:crypto，
 * 保证测试文件可过小程序侧 tsconfig（无 @types/node）。
 */
const KEY = Uint8Array.from([
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
  0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f,
])
const IV = Uint8Array.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c])
const ZERO_KEY = new Uint8Array(32)
const ZERO_IV = new Uint8Array(12)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function fromBase64(value: string): Uint8Array {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const bytes = new Uint8Array((value.length / 4) * 3 - padding)
  let offset = 0
  for (let index = 0; index < value.length; index += 4) {
    const c0 = B64.indexOf(value[index] ?? '')
    const c1 = B64.indexOf(value[index + 1] ?? '')
    const c2 = value[index + 2] === '=' ? 0 : B64.indexOf(value[index + 2] ?? '')
    const c3 = value[index + 3] === '=' ? 0 : B64.indexOf(value[index + 3] ?? '')
    bytes[offset] = (c0 << 2) | (c1 >>> 4)
    offset += 1
    if (offset < bytes.length) {
      bytes[offset] = ((c1 & 0x0f) << 4) | (c2 >>> 2)
      offset += 1
    }
    if (offset < bytes.length) {
      bytes[offset] = ((c2 & 0x03) << 6) | c3
      offset += 1
    }
  }
  return bytes
}

function toBase64(bytes: Uint8Array): string {
  let encoded = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0
    const b1 = bytes[index + 1]
    const b2 = bytes[index + 2]
    encoded += B64[b0 >>> 2] ?? ''
    encoded += B64[((b0 & 0x03) << 4) | ((b1 ?? 0) >>> 4)] ?? ''
    encoded += b1 === undefined ? '=' : (B64[((b1 & 0x0f) << 2) | ((b2 ?? 0) >>> 6)] ?? '')
    encoded += b2 === undefined ? '=' : (B64[b2 & 0x3f] ?? '')
  }
  return encoded
}

describe('aes-gcm（AES-256-GCM 纯 JS，Node crypto 固定向量）', () => {
  it('空明文：仅 iv + tag（零 key / 零 iv 与 NIST 向量一致）', () => {
    expect(aesGcmEncrypt(ZERO_KEY, '', ZERO_IV)).toBe('AAAAAAAAAAAAAAAAUw+K+8dFNrmpY7TxxMtziw==')
    expect(aesGcmDecrypt(ZERO_KEY, 'AAAAAAAAAAAAAAAAUw+K+8dFNrmpY7TxxMtziw==')).toBe('')
  })

  it('ascii 明文加密 / 解密（含 iv/ct/tag 布局）', () => {
    const encrypted = aesGcmEncrypt(KEY, 'walnut-mini-storage-test', IV)
    expect(encrypted).toBe(
      'AQIDBAUGBwgJCgsMcos2u5ng3eslzApqY2eFWiMkhNPjCCOx8k0VX/5PigyPqTR+YJdD8A==',
    )
    expect(aesGcmDecrypt(KEY, encrypted)).toBe('walnut-mini-storage-test')
    expect(fromBase64(encrypted).subarray(0, 12)).toEqual(IV)
  })

  it('utf-8 中文 + emoji 明文', () => {
    const plaintext = '管理端 - miniapp 会话凭据 🔐'
    const encrypted = aesGcmEncrypt(KEY, plaintext, IV)
    expect(encrypted).toBe(
      'AQIDBAUGBwgJCgsM4kT7MnwSFy3jgk5nfXqEQSMzkd5z0cotDsIcozNQ+2ukFARL/i7qON5ghB02GbUp6BfuWys=',
    )
    expect(aesGcmDecrypt(KEY, encrypted)).toBe(plaintext)
  })

  it('多块明文（100 字节）跨 CTR 块边界', () => {
    const encrypted = aesGcmEncrypt(KEY, 'x'.repeat(100), IV)
    expect(encrypted).toBe(
      'AQIDBAUGBwgJCgsMfZIirZTsiP402hs/aGuSUDo7mYbvFSi92SeBXObODr38nOOnFs2U58jUwp29o4Al5o43mKzhTglOBXS1F3lMdA8Fc1vHiSWYM2rIAoNAe9+lSEhQmlGGuALu7nNYhlhb774UBbIWAFNxlqEoytz7Svo4AQA=',
    )
    expect(aesGcmDecrypt(KEY, encrypted)).toBe('x'.repeat(100))
  })

  it('零 key / 零 iv：16 字节零明文（NIST 向量）', () => {
    const plaintext = '\0'.repeat(16)
    const encrypted = aesGcmEncrypt(ZERO_KEY, plaintext, ZERO_IV)
    expect(encrypted).toBe('AAAAAAAAAAAAAAAAzqdAPU1ga24HTsXTuvOdGNDRyKeZmWvwJluYtdSKuRk=')
    expect(aesGcmDecrypt(ZERO_KEY, encrypted)).toBe(plaintext)
  })

  it('篡改密文 / tag / iv 或换 key ⇒ 认证失败返回 null', () => {
    const encrypted = aesGcmEncrypt(KEY, 'secret payload', IV)
    const bytes = fromBase64(encrypted)

    const tamperedCipher = new Uint8Array(bytes)
    tamperedCipher[12] = (tamperedCipher[12] ?? 0) ^ 1
    expect(aesGcmDecrypt(KEY, toBase64(tamperedCipher))).toBeNull()

    const tamperedTag = new Uint8Array(bytes)
    tamperedTag[tamperedTag.length - 1] = (tamperedTag[tamperedTag.length - 1] ?? 0) ^ 1
    expect(aesGcmDecrypt(KEY, toBase64(tamperedTag))).toBeNull()

    const tamperedIv = new Uint8Array(bytes)
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 1
    expect(aesGcmDecrypt(KEY, toBase64(tamperedIv))).toBeNull()

    const wrongKey = new Uint8Array(KEY)
    wrongKey[0] = (wrongKey[0] ?? 0) ^ 1
    expect(aesGcmDecrypt(wrongKey, encrypted)).toBeNull()
  })

  it('坏格式 / 过短载荷 / 非法 key/iv 一律 fail-closed', () => {
    expect(aesGcmDecrypt(KEY, 'not base64!')).toBeNull()
    expect(aesGcmDecrypt(KEY, 'AA==')).toBeNull()
    expect(aesGcmDecrypt(new Uint8Array(16), aesGcmEncrypt(KEY, 'x', IV))).toBeNull()
    expect(() => aesGcmEncrypt(new Uint8Array(16), 'x', IV)).toThrow(TypeError)
    expect(() => aesGcmEncrypt(KEY, 'x', new Uint8Array(16))).toThrow(TypeError)
  })
})

describe('aes-gcm AAD（storage-sdk v2 记录 AAD，Node crypto 固定向量）', () => {
  // 固定 AAD = buildRecordAad({ namespace: 'walnut-miniapp.credential-store',
  // recordKey: 'WALNUT_MINI_ACCESS_TOKEN', kid: 'k1-0123456789abcdef', version: 2,
  // alg: 'AES-256-GCM', exp: null }) 的规范 JSON UTF-8 字节。
  const AAD_JSON =
    '["walnut-storage-record-v2","walnut-miniapp.credential-store","WALNUT_MINI_ACCESS_TOKEN","k1-0123456789abcdef",2,"AES-256-GCM",null]'
  const AAD = Uint8Array.from(AAD_JSON, (char) => char.charCodeAt(0))
  const PLAINTEXT = 'walnut-mini-storage-aad'
  // key=00..1f, iv=01..0c, aad 如上；Node createCipheriv('aes-256-gcm').setAAD 产出。
  const EXPECTED = 'AQIDBAUGBwgJCgsMcos2u5ng3eslzApqY2eFWiMkhNP2DDT/Psk8Z4hcCeBSm7OceqzO'

  it('aad 参与 tag 计算：与 Node 固定向量逐字节一致', () => {
    expect(aesGcmEncrypt(KEY, PLAINTEXT, IV, AAD)).toBe(EXPECTED)
    expect(aesGcmDecrypt(KEY, EXPECTED, AAD)).toBe(PLAINTEXT)
  })

  it('aad 不同 / 缺省 / 被篡改 ⇒ 认证失败返回 null（不返回明文）', () => {
    const wrongAad = new Uint8Array(AAD)
    wrongAad[wrongAad.length - 2] = (wrongAad[wrongAad.length - 2] ?? 0) ^ 1
    expect(aesGcmDecrypt(KEY, EXPECTED, wrongAad)).toBeNull()
    expect(aesGcmDecrypt(KEY, EXPECTED)).toBeNull()
    expect(aesGcmDecrypt(KEY, aesGcmEncrypt(KEY, PLAINTEXT, IV), AAD)).toBeNull()
    expect(aesGcmDecrypt(KEY, aesGcmEncrypt(KEY, PLAINTEXT, IV, AAD), AAD)).toBe(PLAINTEXT)
  })

  it('分段 seal/open（v2 记录 iv/ct/tag）：带 AAD 往返；换 AAD 拒绝', () => {
    const parts = aesGcmSealParts(KEY, PLAINTEXT, IV, AAD)
    expect(parts.iv).toEqual(IV)
    expect(parts.tag.length).toBe(16)
    expect(parts.ct.length).toBe(PLAINTEXT.length)
    expect(aesGcmOpenParts(KEY, parts, AAD)).toBe(PLAINTEXT)
    expect(aesGcmOpenParts(KEY, parts)).toBeNull()
    expect(
      aesGcmOpenParts(
        KEY,
        {
          ...parts,
          tag: Uint8Array.from(parts.tag, (byte, index) => (index === 0 ? byte ^ 1 : byte)),
        },
        AAD,
      ),
    ).toBeNull()
  })

  it('空 AAD 与无 AAD 等价（v1 兼容）；空明文带 AAD 也可往返', () => {
    expect(aesGcmEncrypt(KEY, 'v1', IV, new Uint8Array(0))).toBe(aesGcmEncrypt(KEY, 'v1', IV))
    const empty = aesGcmSealParts(KEY, '', IV, AAD)
    expect(empty.ct.length).toBe(0)
    expect(aesGcmOpenParts(KEY, empty, AAD)).toBe('')
  })
})
