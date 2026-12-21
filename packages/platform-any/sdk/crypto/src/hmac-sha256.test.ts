import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  hmacSha256Bytes,
  hmacSha256Hex,
  sha256Bytes,
  signHmacSha256Hex,
  utf8Bytes,
} from './hmac-sha256'

function repeatByte(byte: number, length: number): Uint8Array {
  return new Uint8Array(length).fill(byte)
}

function nodeHmac(message: string | Uint8Array, key: string | Uint8Array): string {
  return createHmac('sha256', typeof key === 'string' ? Buffer.from(key, 'utf8') : key)
    .update(typeof message === 'string' ? Buffer.from(message, 'utf8') : message)
    .digest('hex')
}

describe('hmac-sha256（RFC 4231 向量）', () => {
  it('用例 1：key=0x0b×20，data="Hi There"', () => {
    expect(hmacSha256Hex('Hi There', repeatByte(0x0b, 20))).toBe(
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    )
  })

  it('用例 2：key="Jefe"，data="what do ya want for nothing?"', () => {
    expect(hmacSha256Hex('what do ya want for nothing?', 'Jefe')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    )
  })

  it('用例 3：key=0xaa×20，data=0xdd×50', () => {
    expect(hmacSha256Hex(repeatByte(0xdd, 50), repeatByte(0xaa, 20))).toBe(
      '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
    )
  })

  it('用例 4：key=0x01..0x19（25 字节），data=0xcd×50', () => {
    const key = Uint8Array.from({ length: 25 }, (_, index) => index + 1)
    expect(hmacSha256Hex(repeatByte(0xcd, 50), key)).toBe(
      '82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b',
    )
  })

  it('用例 6：超块长 key（0xaa×131）先做 SHA-256', () => {
    expect(
      hmacSha256Hex(
        'Test Using Larger Than Block-Size Key - Hash Key First',
        repeatByte(0xaa, 131),
      ),
    ).toBe('60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54')
  })
})

describe('hmac-sha256（Node createHmac 交叉验证）', () => {
  it('与 Node 一致：普通 key / 超 64 字节 key / UTF-8 消息', () => {
    const cases: Array<[string, string]> = [
      ['walnut-native-sign-raw', 'k'.repeat(64)],
      ['x'.repeat(1000), 'long-key-'.repeat(20)],
      [
        'POST|/auth/wechat/status|a=1&b=中文|timestamp=1700000000000|nonce=abc|ua=walnut-miniapp',
        'sign-key-测试',
      ],
      ['', ''],
      ['a'.repeat(64), 'b'.repeat(64)],
      ['a'.repeat(65), 'b'.repeat(64)],
    ]

    for (const [message, key] of cases) {
      expect(hmacSha256Hex(message, key)).toBe(nodeHmac(message, key))
    }
  })

  it('二进制消息 / 二进制 key 与 Node 一致', () => {
    const message = Uint8Array.from({ length: 257 }, (_, index) => (index * 31) % 256)
    const key = Uint8Array.from({ length: 73 }, (_, index) => (index * 17) % 256)

    expect(hmacSha256Bytes(message, key)).toEqual(
      new Uint8Array(createHmac('sha256', key).update(message).digest()),
    )
  })
})

describe('sha256 / utf8Bytes', () => {
  it('sha256Bytes 与 Node createHash 一致（空串 / 中文 / 长消息）', () => {
    for (const input of ['', 'abc', '中文-🚀', 'x'.repeat(1000)]) {
      const bytes = utf8Bytes(input)
      expect(sha256Bytes(bytes)).toEqual(
        new Uint8Array(createHash('sha256').update(Buffer.from(input, 'utf8')).digest()),
      )
    }
  })

  it('utf8Bytes 与 TextEncoder 一致，非法代理项替换为 U+FFFD', () => {
    const samples = ['', 'abc', '中文', '🚀', '\uD800', '\uDC00', 'a\uD800b', 'a\uDC00b']
    for (const sample of samples) {
      expect(utf8Bytes(sample)).toEqual(new TextEncoder().encode(sample))
    }
  })
})

describe('signHmacSha256Hex（WebCrypto 优先 / 纯 JS 回退）', () => {
  it('webCrypto 可用时与纯 JS / Node 一致', async () => {
    const message = 'POST|/x|a=1|timestamp=1|nonce=abc|ua=walnut-miniapp'
    const key = 'k'.repeat(64)

    await expect(signHmacSha256Hex(message, key)).resolves.toBe(hmacSha256Hex(message, key))
    await expect(signHmacSha256Hex(message, key)).resolves.toBe(nodeHmac(message, key))
    await expect(signHmacSha256Hex(message, 'sign-key-测试')).resolves.toBe(
      nodeHmac(message, 'sign-key-测试'),
    )
    await expect(signHmacSha256Hex(message, Uint8Array.from([1, 2, 3]))).resolves.toBe(
      nodeHmac(message, Uint8Array.from([1, 2, 3])),
    )
  })

  it('crypto.subtle 缺失时回落纯 JS，结果仍一致', async () => {
    vi.stubGlobal('crypto', {})

    await expect(signHmacSha256Hex('payload', 'key'.repeat(16))).resolves.toBe(
      hmacSha256Hex('payload', 'key'.repeat(16)),
    )
  })

  it('crypto.subtle 抛错时也回落纯 JS（非安全上下文形态）', async () => {
    vi.stubGlobal('crypto', {
      subtle: {
        importKey: () => Promise.reject(new Error('insecure context')),
        sign: () => Promise.reject(new Error('insecure context')),
      },
    })

    await expect(signHmacSha256Hex('payload', 'key')).resolves.toBe(hmacSha256Hex('payload', 'key'))
  })
})
