import { createHmac } from 'node:crypto'
import { RequestHeaders } from '@walnut/contract'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { hmacSha256Hex } from '@/utils/hmac-sha256'
import {
  buildNativeSignHeaders,
  buildNativeSignRaw,
  generateSignNonce,
  NATIVE_SIGN_KEY_ID_HEADER,
  NATIVE_SIGN_MODE_HEADER,
  NATIVE_SIGN_MODE_VALUE,
  signHmacSha256Hex,
} from './sign'

describe('原生签名头名（与 CORS allowHeader 同一真源）', () => {
  it('旧头名常量 X-Sign-Mode / X-Sign-Key-Id 仍取自 @walnut/contract RequestHeaders（仅为兼容导出 / CORS 保留）', () => {
    expect(NATIVE_SIGN_MODE_HEADER).toBe(RequestHeaders.SIGN_MODE)
    expect(NATIVE_SIGN_KEY_ID_HEADER).toBe(RequestHeaders.SIGN_KEY_ID)
    expect(NATIVE_SIGN_MODE_HEADER).toBe('X-Sign-Mode')
    expect(NATIVE_SIGN_KEY_ID_HEADER).toBe('X-Sign-Key-Id')
  })
})

describe('hmacSha256Hex（纯 JS 兜底）', () => {
  it('与 Node createHmac 的结果一致（RFC 4231 形态）', () => {
    const message = 'walnut-native-sign-raw'
    const key = 'k'.repeat(64)

    expect(hmacSha256Hex(message, key)).toBe(
      createHmac('sha256', key).update(message, 'utf8').digest('hex'),
    )
  })

  it('超过 64 字节的 key 先做 SHA-256', () => {
    const message = 'x'.repeat(1000)
    const key = 'long-key-'.repeat(20)

    expect(hmacSha256Hex(message, key)).toBe(
      createHmac('sha256', key).update(message, 'utf8').digest('hex'),
    )
  })
})

describe('buildNativeSignRaw', () => {
  it('逐字节拼接：METHOD|path?query|扁平 body 排序|timestamp|nonce|ua', () => {
    const raw = buildNativeSignRaw(
      {
        method: 'post',
        path: '/system/user/me?b=2&a=1',
        body: { b: { d: 4, c: 3 }, a: 1 },
      },
      1_760_000_000_000,
      'a'.repeat(32),
      MINIAPP_SIGN_UA,
    )

    expect(raw).toBe(
      [
        'POST',
        '/system/user/me?b=2&a=1',
        'a=1&b.c=3&b.d=4',
        'timestamp=1760000000000',
        `nonce=${'a'.repeat(32)}`,
        `ua=${MINIAPP_SIGN_UA}`,
      ].join('|'),
    )
  })

  it('无 query 时不出现 ?；字符串 body 按 JSON 解析', () => {
    const raw = buildNativeSignRaw(
      {
        method: 'POST',
        path: '/auth/otp/verify',
        body: JSON.stringify({ identifier: 'a@b.com', type: 'email' }),
      },
      1,
      'b'.repeat(32),
      MINIAPP_SIGN_UA,
    )

    expect(raw).toBe(
      [
        'POST',
        '/auth/otp/verify',
        'identifier=a@b.com&type=email',
        'timestamp=1',
        `nonce=${'b'.repeat(32)}`,
        `ua=${MINIAPP_SIGN_UA}`,
      ].join('|'),
    )
  })
})

describe('buildNativeSignHeaders', () => {
  it('默认只输出最小三头：X-Sign: v1.<kid>.<hmac> / X-Nonce / X-Timestamp', async () => {
    const signKey = 'c'.repeat(64)
    const nonce = 'd'.repeat(32)
    const timestamp = 1_760_000_000_000

    const headers = await buildNativeSignHeaders({
      method: 'GET',
      path: '/auth/permissions',
      signKey,
      signKeyId: 'kid-1',
      ua: MINIAPP_SIGN_UA,
      timestamp,
      nonce,
    })

    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      body: undefined,
      timestamp,
      nonce,
      ua: MINIAPP_SIGN_UA,
    })

    expect(headers).toEqual({
      'X-Sign': `v1.kid-1.${createHmac('sha256', signKey).update(raw, 'utf8').digest('hex')}`,
      'X-Nonce': nonce,
      'X-Timestamp': String(timestamp),
    })
    expect(Object.keys(headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
    expect(headers).not.toHaveProperty(NATIVE_SIGN_MODE_HEADER)
    expect(headers).not.toHaveProperty('X-Sign-Key-Id')
    // 旧常量仍导出（兼容旧调用方 / CORS 常量保留），但默认头不再使用。
    expect(NATIVE_SIGN_MODE_VALUE).toBe('native')
  })

  it('签名：WebCrypto 与纯 JS 结果一致', async () => {
    await expect(signHmacSha256Hex('payload', 'key'.repeat(16))).resolves.toBe(
      hmacSha256Hex('payload', 'key'.repeat(16)),
    )
  })

  it('nonce 恒为 32 位小写 hex', () => {
    for (let index = 0; index < 20; index += 1) {
      expect(generateSignNonce()).toMatch(/^[0-9a-f]{32}$/)
    }
  })

  it('无 getRandomValues 时用两次 32 位随机拼 16 hex，总长仍为 32', () => {
    vi.stubGlobal('crypto', {})

    try {
      for (let index = 0; index < 20; index += 1) {
        expect(generateSignNonce(1_760_000_000_000)).toMatch(/^[0-9a-f]{32}$/)
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
