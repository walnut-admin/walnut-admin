import type { SignableRequest } from './types'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { RequestHeaders } from '@walnut/contract/http'
import { describe, expect, it, vi } from 'vitest'
import {
  buildNativeSignHeaders,
  buildNativeSignHeadersLegacy,
  buildNativeSignHeadersLegacySync,
  buildNativeSignHeadersSync,
  buildNativeSignRaw,
  createNativeSessionSigner,
  formatNativeSignHeaderValue,
  isNativeSignV1Value,
  MINIAPP_SIGN_MODE_VALUE,
  NATIVE_SIGN_FORMAT_VERSION,
  NATIVE_SIGN_HMAC_PATTERN,
  NATIVE_SIGN_KEY_ID_HEADER,
  NATIVE_SIGN_KID_PATTERN,
  NATIVE_SIGN_MODE_HEADER,
  NATIVE_SIGN_MODE_VALUE,
  NATIVE_SIGN_V1_PREFIX,
  parseNativeSignHeaderValue,
  signNativeSession,
} from './native-session'
import { MINIAPP_SIGN_UA } from './sign-raw'

const FIXED_TIMESTAMP = 1_760_000_000_000
const FIXED_NONCE = 'd'.repeat(32)

function nodeHmac(raw: string, key: string): string {
  return createHmac('sha256', Buffer.from(key, 'utf8')).update(raw, 'utf8').digest('hex')
}

function envelope(kid: string, hmac: string): string {
  return `v1.${kid}.${hmac}`
}

describe('buildNativeSignRaw（mobile-app 现行向量）', () => {
  it('path 自带 query：逐字节拼接 METHOD|path?query|排序 body|timestamp|nonce|ua', () => {
    const raw = buildNativeSignRaw(
      {
        method: 'post',
        path: '/system/user/me?b=2&a=1',
        body: { b: { d: 4, c: 3 }, a: 1 },
      },
      FIXED_TIMESTAMP,
      'a'.repeat(32),
      MINIAPP_SIGN_UA,
    )

    expect(raw).toBe(
      [
        'POST',
        '/system/user/me?b=2&a=1',
        'a=1&b.c=3&b.d=4',
        `timestamp=${FIXED_TIMESTAMP}`,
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

  it('path + 显式 query 合并（fetch-client 先拆再传的形态；旧实现会丢 query）', () => {
    const raw = buildNativeSignRaw(
      { method: 'GET', path: '/x', query: 'a=1&b=2' },
      FIXED_TIMESTAMP,
      FIXED_NONCE,
    )

    expect(raw).toBe(
      `GET|/x?a=1&b=2||timestamp=${FIXED_TIMESTAMP}|nonce=${FIXED_NONCE}|ua=walnut-miniapp`,
    )
  })
})

describe('native 签名头契约常量与 v1 wire 格式', () => {
  it('legacy 头名常量仍来自 @walnut/contract RequestHeaders（CORS allowlist 自动带出，旧客户端兼容窗口）', () => {
    expect(NATIVE_SIGN_MODE_HEADER).toBe(RequestHeaders.SIGN_MODE)
    expect(NATIVE_SIGN_KEY_ID_HEADER).toBe(RequestHeaders.SIGN_KEY_ID)
    expect(NATIVE_SIGN_MODE_HEADER).toBe('X-Sign-Mode')
    expect(NATIVE_SIGN_KEY_ID_HEADER).toBe('X-Sign-Key-Id')
    for (const header of [
      NATIVE_SIGN_MODE_HEADER,
      NATIVE_SIGN_KEY_ID_HEADER,
      'X-Sign',
      'X-Nonce',
      'X-Timestamp',
    ]) {
      expect(Object.values(RequestHeaders)).toContain(header)
    }
  })

  it('v1 格式常量/解析从 SDK 导出，且与 @walnut/utils/sign-header 同源', () => {
    expect(NATIVE_SIGN_V1_PREFIX).toBe('v1.')
    expect(NATIVE_SIGN_FORMAT_VERSION).toBe('v1')
    expect(isNativeSignV1Value(`v1.kid-1.${'a'.repeat(64)}`)).toBe(true)
    expect(isNativeSignV1Value('a'.repeat(64))).toBe(false)
    expect(NATIVE_SIGN_KID_PATTERN.test('kid-1')).toBe(true)
    expect(NATIVE_SIGN_KID_PATTERN.test('kid.1')).toBe(false)
    expect(NATIVE_SIGN_HMAC_PATTERN.test('a'.repeat(64))).toBe(true)
    expect(formatNativeSignHeaderValue({ kid: 'kid-1', hmac: 'b'.repeat(64) })).toBe(
      `v1.kid-1.${'b'.repeat(64)}`,
    )
    expect(parseNativeSignHeaderValue(`v1.kid-1.${'b'.repeat(64)}`)).toEqual({
      format: 'v1',
      kid: 'kid-1',
      hmac: 'b'.repeat(64),
    })
  })
})

describe('buildNativeSignHeaders（默认 v1 最小三头）', () => {
  const SIGN_KEY = 'c'.repeat(64)

  it('mobile 口径：只发 X-Sign（v1.kid.hmac）/ X-Nonce / X-Timestamp，不发 Mode / KeyId', async () => {
    const headers = await buildNativeSignHeaders({
      method: 'GET',
      path: '/auth/permissions',
      signKey: SIGN_KEY,
      signKeyId: 'kid-1',
      ua: MINIAPP_SIGN_UA,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })

    const raw = buildNativeSignRaw(
      { method: 'GET', path: '/auth/permissions' },
      FIXED_TIMESTAMP,
      FIXED_NONCE,
      MINIAPP_SIGN_UA,
    )
    const hmac = nodeHmac(raw, SIGN_KEY)

    expect(headers).toEqual({
      'X-Sign': envelope('kid-1', hmac),
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(Object.keys(headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
    expect(headers).not.toHaveProperty('X-Sign-Mode')
    expect(headers).not.toHaveProperty('X-Sign-Key-Id')
    expect(headers['X-Sign'].startsWith('v1.kid-1.')).toBe(true)
    expect(headers['X-Sign'].slice('v1.kid-1.'.length)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('miniapp 固定向量 1：UTF-8 key + 中文 body → v1.key-id-1.<原 hmac>', async () => {
    const headers = await buildNativeSignHeaders({
      method: 'POST',
      path: '/auth/wechat/status',
      body: { a: 1, b: '中文' },
      signKey: 'sign-key-测试',
      signKeyId: 'key-id-1',
      timestamp: 1_700_000_000_000,
      nonce: '0123456789abcdef0123456789abcdef',
    })

    expect(headers).toEqual({
      'X-Sign': 'v1.key-id-1.a26b3151d60866a7e30a3fea538eff590281bc1bdf35ebaa3a287f0de9149d9a',
      'X-Nonce': '0123456789abcdef0123456789abcdef',
      'X-Timestamp': '1700000000000',
    })
  })

  it('miniapp 固定向量 2：手机号登录端点（raw 与 HMAC 不变，仅信封包装）', async () => {
    const headers = await buildNativeSignHeaders({
      method: 'POST',
      path: '/auth/wechat/phone',
      body: { phoneCode: 'p1' },
      signKey: 'sign-key-测试',
      signKeyId: 'key-id-1',
      timestamp: 1_700_000_000_000,
      nonce: '0123456789abcdef0123456789abcdef',
    })

    expect(headers['X-Sign']).toBe(
      'v1.key-id-1.438d6fbff999ffb9f48cd61a8e9825746b3a65e3f02c926e3a630c7f4b426868',
    )
  })

  it('传入 mode（旧调用方兼容）不影响 v1 头：仍只有三头、值逐字节相同', async () => {
    const base = {
      method: 'POST' as const,
      path: '/x',
      body: { b: 2, a: 1 },
      signKey: SIGN_KEY,
      signKeyId: 'kid-1',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    }
    const defaultHeaders = await buildNativeSignHeaders(base)
    const nativeHeaders = await buildNativeSignHeaders({ ...base, mode: 'native' })
    const miniappHeaders = await buildNativeSignHeaders({ ...base, mode: 'miniapp' })

    expect(nativeHeaders).toEqual(defaultHeaders)
    expect(miniappHeaders).toEqual(defaultHeaders)
    expect(Object.keys(miniappHeaders).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
  })

  it('缺省 ua = MINIAPP_SIGN_UA；同步 / 异步结果逐字节一致且为 v1 信封', async () => {
    const input = {
      method: 'POST',
      path: '/x',
      body: { b: 2, a: 1 },
      signKey: SIGN_KEY,
      signKeyId: 'kid-1',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    }

    const syncHeaders = buildNativeSignHeadersSync(input)
    const asyncHeaders = await buildNativeSignHeaders(input)

    expect(syncHeaders).toEqual(asyncHeaders)
    expect(syncHeaders).toEqual({
      'X-Sign': envelope(
        'kid-1',
        nodeHmac(
          buildNativeSignRaw(
            { method: 'POST', path: '/x', body: { b: 2, a: 1 } },
            FIXED_TIMESTAMP,
            FIXED_NONCE,
            MINIAPP_SIGN_UA,
          ),
          SIGN_KEY,
        ),
      ),
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
  })

  it('生产路径自动生成 32 位 hex nonce 与当前时间戳；X-Sign 符合 v1.kid.hmac', async () => {
    const headers = await buildNativeSignHeaders({
      method: 'GET',
      path: '/x',
      signKey: 'sign-key-测试',
      signKeyId: 'k',
    })

    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(Number(headers['X-Timestamp'])).toBeGreaterThan(0)
    expect(headers['X-Sign']).toMatch(/^v1\.k\.[0-9a-f]{64}$/)
    expect(Object.keys(headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
  })

  it('kid 含分隔符 / 空白 / 控制字符或超长 → fail-closed（RangeError，不产出畸形头）', async () => {
    for (const signKeyId of ['kid.1', 'kid 1', 'kid\r\nX-Evil: 1', 'a'.repeat(65), '']) {
      await expect(
        buildNativeSignHeaders({
          method: 'GET',
          path: '/x',
          signKey: SIGN_KEY,
          signKeyId,
        }),
      ).rejects.toBeInstanceOf(RangeError)
      expect(() =>
        buildNativeSignHeadersSync({ method: 'GET', path: '/x', signKey: SIGN_KEY, signKeyId }),
      ).toThrow(RangeError)
    }
  })
})

describe('legacy 五头构造器（仅兼容窗口 / 迁移测试）', () => {
  const SIGN_KEY = 'c'.repeat(64)

  it('buildNativeSignHeadersLegacy：旧 X-Sign-Mode / X-Sign-Key-Id / 裸 hex X-Sign 等五头不变', async () => {
    const raw = buildNativeSignRaw(
      { method: 'POST', path: '/x', body: { a: 1 } },
      FIXED_TIMESTAMP,
      FIXED_NONCE,
      MINIAPP_SIGN_UA,
    )
    const hmac = nodeHmac(raw, SIGN_KEY)

    const mobileHeaders = await buildNativeSignHeadersLegacy({
      method: 'POST',
      path: '/x',
      body: { a: 1 },
      signKey: SIGN_KEY,
      signKeyId: 'kid-1',
      ua: MINIAPP_SIGN_UA,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    expect(mobileHeaders).toEqual({
      [NATIVE_SIGN_MODE_HEADER]: NATIVE_SIGN_MODE_VALUE,
      [NATIVE_SIGN_KEY_ID_HEADER]: 'kid-1',
      'X-Sign': hmac,
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(isNativeSignV1Value(mobileHeaders['X-Sign'])).toBe(false)
    expect(parseNativeSignHeaderValue(mobileHeaders['X-Sign'])).toEqual({
      format: 'legacy',
      hmac,
    })

    const miniappHeaders = await buildNativeSignHeadersLegacy({
      method: 'POST',
      path: '/x',
      body: { a: 1 },
      signKey: SIGN_KEY,
      signKeyId: 'kid-1',
      ua: MINIAPP_SIGN_UA,
      mode: MINIAPP_SIGN_MODE_VALUE,
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })
    expect(miniappHeaders).toEqual({
      ...mobileHeaders,
      [NATIVE_SIGN_MODE_HEADER]: MINIAPP_SIGN_MODE_VALUE,
    })
  })

  it('legacy 同步 / 异步逐字节一致', async () => {
    const input = {
      method: 'POST',
      path: '/x',
      body: { b: 2, a: 1 },
      signKey: SIGN_KEY,
      signKeyId: 'kid-1',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    }

    expect(buildNativeSignHeadersLegacySync(input)).toEqual(
      await buildNativeSignHeadersLegacy(input),
    )
  })
})

describe('signNativeSession / createNativeSessionSigner', () => {
  const credentials = { signKey: 'c'.repeat(64), signKeyId: 'kid-1' }

  it('默认 v1：headers 三头且与明细一致；signature 仍是裸 hmac', async () => {
    const result = await signNativeSession(
      { method: 'POST', path: '/x', body: { a: 1 } },
      credentials,
      {
        ua: MINIAPP_SIGN_UA,
        timestamp: FIXED_TIMESTAMP,
        nonce: FIXED_NONCE,
      },
    )

    expect(result).toMatchObject({
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
      keyId: 'kid-1',
      mode: 'native',
      format: 'v1',
    })
    expect(result.signature).toBe(nodeHmac(result.raw, credentials.signKey))
    expect(result.headers).toEqual({
      'X-Sign': envelope('kid-1', result.signature),
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(Object.keys(result.headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
  })

  it('format=legacy 仍可输出旧五头（mode 可切 miniapp）', async () => {
    const result = await signNativeSession(
      { method: 'POST', path: '/x', body: { a: 1 } },
      credentials,
      {
        format: 'legacy',
        mode: 'miniapp',
        ua: MINIAPP_SIGN_UA,
        timestamp: FIXED_TIMESTAMP,
        nonce: FIXED_NONCE,
      },
    )

    expect(result).toMatchObject({
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
      keyId: 'kid-1',
      mode: 'miniapp',
      format: 'legacy',
    })
    expect(result.headers).toEqual({
      'X-Sign-Mode': 'miniapp',
      'X-Sign-Key-Id': 'kid-1',
      'X-Sign': result.signature,
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(result.signature).toBe(nodeHmac(result.raw, credentials.signKey))
  })

  it('keyProvider 每笔请求都重新解析凭据（40112 重签后自动用新 keyId / key），不缓存', async () => {
    let keyVersion = 0
    const keyProvider = vi.fn((_request: SignableRequest) => {
      keyVersion += 1
      return {
        signKey: `${'k'.repeat(62)}${String(keyVersion).padStart(2, '0')}`,
        signKeyId: `kid-${keyVersion}`,
      }
    })
    let tick = 0
    const signer = createNativeSessionSigner({
      keyProvider,
      now: () => FIXED_TIMESTAMP + tick,
      nonce: () => FIXED_NONCE,
    })

    const first = await signer.signDetailed({ method: 'GET', path: '/a' })
    tick = 1
    const second = await signer.signDetailed({ method: 'GET', path: '/a' })

    expect(keyProvider).toHaveBeenCalledTimes(2)
    expect(keyProvider.mock.calls[0]?.[0]).toEqual({ method: 'GET', path: '/a' })
    expect(first.keyId).toBe('kid-1')
    expect(second.keyId).toBe('kid-2')
    expect(first.signature).not.toBe(second.signature)
    expect(first.timestamp).toBe(FIXED_TIMESTAMP)
    expect(second.timestamp).toBe(FIXED_TIMESTAMP + 1)
    // kid 折叠进 X-Sign：每笔按自己的 kid 组信封，不再有独立的 X-Sign-Key-Id 头
    expect(first.headers).toEqual({
      'X-Sign': envelope('kid-1', first.signature),
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(second.headers).toEqual({
      'X-Sign': envelope('kid-2', second.signature),
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP + 1),
    })
    expect(first.headers).not.toHaveProperty('X-Sign-Key-Id')
    expect(second.headers).not.toHaveProperty('X-Sign-Key-Id')
    // 每笔 payload 按自己的 timestamp 重算（第二笔不能复用第一笔 raw）
    expect(second.raw).toContain(`timestamp=${FIXED_TIMESTAMP + 1}`)
  })

  it('createNativeSessionSigner({ format: legacy }) 输出旧五头', async () => {
    const signer = createNativeSessionSigner({
      keyProvider: () => credentials,
      format: 'legacy',
      mode: 'miniapp',
      now: () => FIXED_TIMESTAMP,
      nonce: () => FIXED_NONCE,
    })

    const result = await signer.signDetailed({ method: 'GET', path: '/a' })
    expect(result.format).toBe('legacy')
    expect(result.headers).toEqual({
      'X-Sign-Mode': 'miniapp',
      'X-Sign-Key-Id': 'kid-1',
      'X-Sign': result.signature,
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
  })

  it('sign() 只返回 headers；可注入自定义 signer（算法端口）', async () => {
    const seen: Array<{ raw: string; key: string }> = []
    const signer = createNativeSessionSigner({
      keyProvider: () => credentials,
      now: () => FIXED_TIMESTAMP,
      nonce: () => FIXED_NONCE,
      signer: (raw, key) => {
        seen.push({ raw, key })
        return '9'.repeat(64)
      },
    })

    const headers = await signer.sign({ method: 'GET', path: '/a' })
    expect(seen).toEqual([
      {
        raw: buildNativeSignRaw({ method: 'GET', path: '/a' }, FIXED_TIMESTAMP, FIXED_NONCE),
        key: credentials.signKey,
      },
    ])
    expect(headers).toEqual({
      'X-Sign': envelope('kid-1', '9'.repeat(64)),
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(headers).not.toHaveProperty('X-Sign-Mode')
  })

  it('自定义 signer 产出非 64 hex → RangeError（v1 只承载 HMAC-SHA256 hex）', async () => {
    const signer = createNativeSessionSigner({
      keyProvider: () => credentials,
      now: () => FIXED_TIMESTAMP,
      nonce: () => FIXED_NONCE,
      signer: (raw, key) => `custom:${raw.length}:${key.length}`,
    })

    await expect(signer.sign({ method: 'GET', path: '/a' })).rejects.toBeInstanceOf(RangeError)
  })
})
