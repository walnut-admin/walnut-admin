import { describe, expect, it } from 'vitest'
import { hmacSha256Hex, sha256Bytes, utf8Bytes } from './hmac-sha256'

/**
 * 交叉验证真源：
 *   · RFC 4231 的 HMAC-SHA256 官方向量（十六进制原文）；
 *   · 末尾两条「固定业务原文」的期望值由 Node `crypto.createHmac('sha256', key)`
 *     生成后硬编码 —— 运行期测试不 import node:crypto（`src/**` 的 tsconfig 不含
 *     @types/node），但向量本身与 Node 实现逐字节一致。
 */

function repeatByte(byte: number, length: number): Uint8Array {
  return new Uint8Array(length).fill(byte)
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

describe('hmac-sha256（RFC 4231 向量）', () => {
  it('用例 1：20 字节 0x0b key + "Hi There"', () => {
    expect(hmacSha256Hex('Hi There', repeatByte(0x0b, 20))).toBe(
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    )
  })

  it('用例 2：短 key "Jefe"', () => {
    expect(hmacSha256Hex('what do ya want for nothing?', 'Jefe')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    )
  })

  it('用例 3：20 字节 0xaa key + 50 字节 0xdd 消息', () => {
    expect(hmacSha256Hex(repeatByte(0xdd, 50), repeatByte(0xaa, 20))).toBe(
      '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
    )
  })

  it('用例 4：递增 key + 50 字节 0xcd 消息', () => {
    expect(
      hmacSha256Hex(
        repeatByte(0xcd, 50),
        fromHex('0102030405060708090a0b0c0d0e0f10111213141516171819'),
      ),
    ).toBe('82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b')
  })

  it('用例 6：131 字节 key 超过 block size（先哈希 key）', () => {
    expect(
      hmacSha256Hex(
        'Test Using Larger Than Block-Size Key - Hash Key First',
        repeatByte(0xaa, 131),
      ),
    ).toBe('60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54')
  })

  it('用例 7：超长 key + 超长消息', () => {
    expect(
      hmacSha256Hex(
        'This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.',
        repeatByte(0xaa, 131),
      ),
    ).toBe('9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2')
  })

  it('用例 8：64 字节 key 恰等于 block size，按原样使用（生产 signKey UTF-8 恰为 64 字节）', () => {
    expect(hmacSha256Hex('boundary', repeatByte(0x0b, 64))).toBe(
      'ed9fcf831879b0334eb8680861331b8e6fc144881818fe12200d1127275e0fb7',
    )
  })

  it('用例 9：65 字节 key 超过 block size，先 SHA-256（与 64 字节成对锁 > 阈值）', () => {
    expect(hmacSha256Hex('boundary', repeatByte(0x0b, 65))).toBe(
      '3288ffa348abfa666d98b69361c6b2f2d9eb39d31576581bf893c3457a43387b',
    )
  })

  it('用例 10：64 字符 hex signKey（生产形态，hex(authSessionKeyHash)）', () => {
    expect(hmacSha256Hex('walnut-mini', '0123456789abcdef'.repeat(4))).toBe(
      '3ca2b3dc8045c40cc3788e3ff809bdba5ba7392eb1831ca9fb2bb9dc55692a92',
    )
  })
})

describe('hmac-sha256（小程序签名原文向量，Node crypto 生成）', () => {
  it('utf-8 key + 业务原文（含中文）', () => {
    const raw =
      'POST|/auth/wechat/status||timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp'
    expect(hmacSha256Hex(raw, 'sign-key-测试')).toBe(
      '7baa0065948e280e23f871d786f8ebee37a4d47a8fcdb1ca1fdb0187f656146b',
    )
  })

  it('get 无 body 的原文', () => {
    const raw =
      'GET|/system/device/initial||timestamp=1700000000000|nonce=abcdefabcdefabcdefabcdefabcdefab|ua=walnut-miniapp'
    expect(hmacSha256Hex(raw, 'sign-key-测试')).toBe(
      '3310c4b8fd2fc8ad1ad98519113f53d243e21429e1c42aeb1422679a69cce381',
    )
  })

  it('返回小写十六进制、长度固定 64', () => {
    const digest = hmacSha256Hex('x', 'y')
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('utf8Bytes / sha256Bytes', () => {
  it('中文按 UTF-8 编码（与 TextEncoder 同字节）', () => {
    expect(Array.from(utf8Bytes('管理端'))).toEqual([
      0xe7, 0xae, 0xa1, 0xe7, 0x90, 0x86, 0xe7, 0xab, 0xaf,
    ])
  })

  it('emoji 走四字节路径', () => {
    expect(Array.from(utf8Bytes('🔐'))).toEqual([0xf0, 0x9f, 0x94, 0x90])
  })

  it('孤立代理项按 U+FFFD 编码（不产生非法 UTF-8）', () => {
    expect(Array.from(utf8Bytes('\uD800'))).toEqual([0xef, 0xbf, 0xbd])
  })

  it('sha-256 空串是标准摘要', () => {
    expect(
      Array.from(sha256Bytes(new Uint8Array()))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join(''),
    ).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })
})
