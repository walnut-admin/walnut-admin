import { createHmac } from 'node:crypto'
import { RequestHeaders } from '@walnut/contract'
import { NATIVE_SIGN_V1_PREFIX } from '@walnut/sign-sdk/native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearSignCredentials,
  createAuthCredentialStore,
  getSignCredentials,
  setSignCredentials,
} from './auth-token'
import {
  buildMiniAppSignHeaders,
  buildMiniAppSignRaw,
  ensureSignKey,
  generateMiniAppNonce,
  isSignCredentialsUsable,
  MINIAPP_SIGN_KEY_ID_HEADER,
  MINIAPP_SIGN_MODE_HEADER,
  MINIAPP_SIGN_MODE_VALUE,
  SIGN_KEY_EXPIRY_SKEW_MS,
} from './wechat-sign'

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))

  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
      return true
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

const FIXED_TIMESTAMP = 1_700_000_000_000
const FIXED_NONCE = '0123456789abcdef0123456789abcdef'
const SIGN_KEY = 'sign-key-测试'

describe('原生签名头名（与 CORS allowHeader 同一真源）', () => {
  it('旧头名常量 X-Sign-Mode / X-Sign-Key-Id 仍取自 @walnut/contract RequestHeaders（兼容导出 / CORS 保留）', () => {
    expect(MINIAPP_SIGN_MODE_HEADER).toBe(RequestHeaders.SIGN_MODE)
    expect(MINIAPP_SIGN_KEY_ID_HEADER).toBe(RequestHeaders.SIGN_KEY_ID)
    expect(MINIAPP_SIGN_MODE_HEADER).toBe('X-Sign-Mode')
    expect(MINIAPP_SIGN_KEY_ID_HEADER).toBe('X-Sign-Key-Id')
    expect(MINIAPP_SIGN_MODE_VALUE).toBe('miniapp')
    expect(NATIVE_SIGN_V1_PREFIX).toBe('v1.')
  })
})

describe('buildMiniAppSignRaw（与服务端 buildSignRaw 同口径）', () => {
  it('path + 扁平化 body + 固定 UA', () => {
    expect(
      buildMiniAppSignRaw(
        { method: 'POST', url: '/auth/wechat/status', data: { a: 1, b: '中文' } },
        FIXED_TIMESTAMP,
        FIXED_NONCE,
      ),
    ).toBe(
      'POST|/auth/wechat/status|a=1&b=中文|timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
    )
  })

  it('url 自带 query 时拆到 path / query，不产生双问号', () => {
    expect(
      buildMiniAppSignRaw(
        { method: 'get', url: '/auth/wechat/status?x=1&y=2' },
        FIXED_TIMESTAMP,
        FIXED_NONCE,
      ),
    ).toBe(
      'GET|/auth/wechat/status?x=1&y=2||timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
    )
  })

  it('字符串 body 按 JSON 解析（axios 重放时 data 可能已被序列化）', () => {
    expect(
      buildMiniAppSignRaw(
        { method: 'POST', url: '/x', data: '{"a":1}' },
        FIXED_TIMESTAMP,
        FIXED_NONCE,
      ),
    ).toBe(
      'POST|/x|a=1|timestamp=1700000000000|nonce=0123456789abcdef0123456789abcdef|ua=walnut-miniapp',
    )
  })
})

describe('buildMiniAppSignHeaders（固定向量，Node crypto 生成）', () => {
  it('默认最小三头：x-sign = v1.<kid>.<HMAC-SHA256(raw, signKey) hex>，不发 Mode / KeyId', () => {
    const headers = buildMiniAppSignHeaders({
      method: 'POST',
      url: '/auth/wechat/status',
      data: { a: 1, b: '中文' },
      signKey: SIGN_KEY,
      signKeyId: 'key-id-1',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })

    expect(headers).toEqual({
      'X-Sign': 'v1.key-id-1.a26b3151d60866a7e30a3fea538eff590281bc1bdf35ebaa3a287f0de9149d9a',
      'X-Nonce': FIXED_NONCE,
      'X-Timestamp': String(FIXED_TIMESTAMP),
    })
    expect(Object.keys(headers).sort()).toEqual(['X-Nonce', 'X-Sign', 'X-Timestamp'])
    expect(headers).not.toHaveProperty(MINIAPP_SIGN_MODE_HEADER)
    expect(headers).not.toHaveProperty(MINIAPP_SIGN_KEY_ID_HEADER)
  })

  it('get 无 body（手机号登录端点向量）', () => {
    const headers = buildMiniAppSignHeaders({
      method: 'POST',
      url: '/auth/wechat/phone',
      data: { phoneCode: 'p1' },
      signKey: SIGN_KEY,
      signKeyId: 'key-id-1',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })

    expect(headers['X-Sign']).toBe(
      'v1.key-id-1.438d6fbff999ffb9f48cd61a8e9825746b3a65e3f02c926e3a630c7f4b426868',
    )
  })

  it('显式 query（params 序列化结果）与 url 自带 query 按 & 合并进 raw（与服务端 req.url 一致）', () => {
    const request = { method: 'GET', url: '/x?y=1', query: 'a=1&b=x%20y' }
    const raw = buildMiniAppSignRaw(request, FIXED_TIMESTAMP, FIXED_NONCE)
    const headers = buildMiniAppSignHeaders({
      ...request,
      signKey: SIGN_KEY,
      signKeyId: 'key-id-1',
      timestamp: FIXED_TIMESTAMP,
      nonce: FIXED_NONCE,
    })

    expect(raw.split('|')[1]).toBe('/x?y=1&a=1&b=x%20y')
    expect(headers['X-Sign']).toBe(
      `v1.key-id-1.${createHmac('sha256', SIGN_KEY).update(raw, 'utf8').digest('hex')}`,
    )
  })

  it('生产路径自动生成 32 位 hex nonce 与当前时间戳', () => {
    const headers = buildMiniAppSignHeaders({
      method: 'GET',
      url: '/x',
      signKey: SIGN_KEY,
      signKeyId: 'k',
    })

    expect(headers['X-Nonce']).toMatch(/^[0-9a-f]{32}$/)
    expect(Number(headers['X-Timestamp'])).toBeGreaterThan(0)
    expect(headers['X-Sign']).toMatch(/^v1\.k\.[0-9a-f]{64}$/)
    expect(headers).not.toHaveProperty(MINIAPP_SIGN_MODE_HEADER)
    expect(headers).not.toHaveProperty(MINIAPP_SIGN_KEY_ID_HEADER)
  })
})

describe('generateMiniAppNonce', () => {
  it('固定 32 位小写 hex，且连续调用不重复', () => {
    const first = generateMiniAppNonce(FIXED_TIMESTAMP)
    const second = generateMiniAppNonce(FIXED_TIMESTAMP)

    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(second).toMatch(/^[0-9a-f]{32}$/)
    expect(first).not.toBe(second)
  })
})

describe('signKey 存储（分键、可清理）', () => {
  it('用独立键写 JSON，可与 AT/RT 并存且互不覆盖', () => {
    const storage = createMemoryStorage()
    const store = createAuthCredentialStore(storage)

    store.setSignCredentials({ signKey: 'sk-1', signKeyId: 'kid-1', expiresAt: 123 })

    expect(JSON.parse(storage.map.get('WALNUT_MINI_SIGN_KEY') ?? '')).toEqual({
      signKey: 'sk-1',
      signKeyId: 'kid-1',
      expiresAt: 123,
    })
    expect(store.getSignCredentials()).toEqual({
      signKey: 'sk-1',
      signKeyId: 'kid-1',
      expiresAt: 123,
    })
  })

  it('坏 JSON / 缺字段视为没有签名凭据（不抛）', () => {
    for (const raw of ['not-json', JSON.stringify({ signKey: 'sk' }), 'null']) {
      const store = createAuthCredentialStore(createMemoryStorage({ WALNUT_MINI_SIGN_KEY: raw }))
      expect(store.getSignCredentials()).toBeNull()
    }
  })
})

describe('ensureSignKey（单飞 / 复用 / 过期重签）', () => {
  beforeEach(() => {
    clearSignCredentials()
  })

  afterEach(() => {
    clearSignCredentials()
    vi.restoreAllMocks()
  })

  const validResponse = {
    signKey: 'new-sign-key',
    signKeyId: 'new-key-id',
    expiresAt: Date.now() + 3_600_000,
  }

  it('无缓存时调签发端点并落盘；第二次直接复用', async () => {
    const requester = vi.fn().mockResolvedValue(validResponse)

    await expect(ensureSignKey(requester)).resolves.toEqual({
      signKey: 'new-sign-key',
      signKeyId: 'new-key-id',
      expiresAt: validResponse.expiresAt,
    })
    expect(requester).toHaveBeenCalledTimes(1)
    expect(getSignCredentials()?.signKey).toBe('new-sign-key')

    await ensureSignKey(requester)
    expect(requester).toHaveBeenCalledTimes(1)
  })

  it('缓存在 1 分钟余量内视为过期，会重新签发', async () => {
    setSignCredentials({
      signKey: 'stale',
      signKeyId: 'stale-id',
      expiresAt: Date.now() + SIGN_KEY_EXPIRY_SKEW_MS - 1,
    })
    const requester = vi.fn().mockResolvedValue(validResponse)

    await ensureSignKey(requester)

    expect(requester).toHaveBeenCalledTimes(1)
    expect(getSignCredentials()?.signKey).toBe('new-sign-key')
  })

  it('并发调用单飞：只发一次签发请求', async () => {
    let resolveRequester: ((value: typeof validResponse) => void) | undefined
    const requester = vi.fn(
      () =>
        new Promise<typeof validResponse>((resolve) => {
          resolveRequester = resolve
        }),
    )

    const first = ensureSignKey(requester)
    const second = ensureSignKey(requester)
    resolveRequester?.(validResponse)

    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
    expect(requester).toHaveBeenCalledTimes(1)
  })

  it('签发响应缺字段时抛错且不写坏值', async () => {
    const requester = vi.fn().mockResolvedValue({ signKey: '', signKeyId: '', expiresAt: 0 })

    await expect(ensureSignKey(requester)).rejects.toThrow('sign key endpoint')
    expect(getSignCredentials()).toBeNull()
  })

  it('force=true 忽略缓存（40112 重签路径）', async () => {
    setSignCredentials({
      signKey: 'old',
      signKeyId: 'old-id',
      expiresAt: Date.now() + 3_600_000,
    })
    const requester = vi.fn().mockResolvedValue(validResponse)

    await ensureSignKey(requester, { force: true })

    expect(requester).toHaveBeenCalledTimes(1)
    expect(getSignCredentials()?.signKey).toBe('new-sign-key')
  })

  it('isSignCredentialsUsable 边界：过期前 1 分钟即不可用', () => {
    const now = 1_700_000_000_000
    expect(isSignCredentialsUsable(null, now)).toBe(false)
    expect(
      isSignCredentialsUsable(
        { signKey: 'k', signKeyId: 'i', expiresAt: now + SIGN_KEY_EXPIRY_SKEW_MS },
        now,
      ),
    ).toBe(false)
    expect(
      isSignCredentialsUsable(
        { signKey: 'k', signKeyId: 'i', expiresAt: now + SIGN_KEY_EXPIRY_SKEW_MS + 1 },
        now,
      ),
    ).toBe(true)
  })
})
