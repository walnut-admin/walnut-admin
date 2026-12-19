import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { bytesToBase64Url, isSessionDataKey } from './session-key'

describe('bytesToBase64Url / isSessionDataKey', () => {
  it('与 Node base64url 编码一致（含 0/1/2 余数字节）', () => {
    for (const length of [0, 1, 2, 3, 4, 16, 32, 64]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 5) & 0xff)
      expect(bytesToBase64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'))
    }
  })

  it('只接受 32B 无 padding base64url（43 字符）', () => {
    const key = bytesToBase64Url(new Uint8Array(32).fill(1))
    expect(key).toHaveLength(43)
    expect(isSessionDataKey(key)).toBe(true)
    expect(isSessionDataKey(`${key}=`)).toBe(false)
    expect(isSessionDataKey(key.slice(0, 42))).toBe(false)
    expect(isSessionDataKey('not a key')).toBe(false)
    expect(isSessionDataKey(undefined)).toBe(false)
    expect(isSessionDataKey(Buffer.alloc(64, 1).toString('base64url'))).toBe(false)
  })
})
