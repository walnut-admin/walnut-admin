import type { IWalnutAdminDesktopSummaryPayload } from '@walnut/contract/desktop'
import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { generateKeyPairSync, sign } from 'node:crypto'
import { DESKTOP_SUMMARY_VERSION } from '@walnut/contract/desktop'
import { describe, expect, it } from 'vitest'
import {
  buildSummarySigningText,
  DEVICE_SUMMARY_MAX_RESPONSE_BYTES,
  fetchDeviceSummary,
  parseSummaryPayload,
  resolveDeviceApiEndpoint,
  resolveSummaryPublicKeys,
  verifyDeviceSummary,
  verifySummarySignature,
} from './device-summary'

/**
 * 摘要验签单测（ADR 0042 Decision 5）。
 *
 * 用真实 Ed25519 密钥签名：载荷顺序与 `IWalnutAdminDesktopSummaryPayload` 一致，
 * 覆盖验签成功 / 字段篡改 / 过期 / 缺公钥 / 意图不匹配 / 网络与响应形态异常。
 * 所有断言都不依赖日志文本里的敏感值。
 */

const NOW = 1_766_400_000_000
const INTENT = 'intent_summary_abc-123'
const CHALLENGE = 'challenge_summary_xyz-789'

interface SignedSummary {
  payload: IWalnutAdminDesktopSummaryPayload
  sig: string
  publicKey: string
  privateKey: KeyObject
}

function createSignedSummary(
  overrides: Partial<IWalnutAdminDesktopSummaryPayload> = {},
): SignedSummary {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string }
  const publicKey = jwk.x ?? ''
  if (publicKey === '') throw new Error('failed to export test public key')

  const payload: IWalnutAdminDesktopSummaryPayload = {
    v: DESKTOP_SUMMARY_VERSION,
    intentId: INTENT,
    challenge: CHALLENGE,
    origin: 'https://www.walnut-admin.com',
    uaLabel: 'Chrome 142 / Windows 11',
    region: '上海',
    matchCode: '123456',
    createdAt: NOW - 1_000,
    expiresAt: NOW + 120_000,
    ...overrides,
  }

  const sig = sign(
    null,
    Buffer.from(buildSummarySigningText(payload), 'utf8'),
    pair.privateKey,
  ).toString('base64url')

  return { payload, sig, publicKey, privateKey: pair.privateKey }
}

function serverBody(summary: SignedSummary): unknown {
  return { code: 20000, data: { ...summary.payload, sig: summary.sig } }
}

function fakeFetch(body: unknown, init: { status?: number } = {}) {
  return (async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch
}

describe('resolveSummaryPublicKeys', () => {
  it('接受逗号分隔的 base64url 32 字节公钥并去重', () => {
    const first = createSignedSummary().publicKey
    const second = createSignedSummary().publicKey

    expect(resolveSummaryPublicKeys(`${first}, ${second},${first}`)).toEqual([first, second])
  })

  it('未配置 / 非法长度 / 非法字符一律丢弃（缺公钥即 fail-closed）', () => {
    expect(resolveSummaryPublicKeys(undefined)).toEqual([])
    expect(resolveSummaryPublicKeys('')).toEqual([])
    expect(resolveSummaryPublicKeys('AAAA')).toEqual([])
    expect(resolveSummaryPublicKeys(`${createSignedSummary().publicKey}, not-a-key`)).toHaveLength(
      1,
    )
  })
})

describe('parseSummaryPayload / 验签', () => {
  it('按固定字段顺序重建载荷，未知字段被忽略', () => {
    const summary = createSignedSummary()
    const payload = parseSummaryPayload({
      ...summary.payload,
      sig: summary.sig,
      evil: 'ignored',
    })

    expect(payload).not.toBeNull()
    expect(Object.keys(payload ?? {})).toEqual([
      'v',
      'intentId',
      'challenge',
      'origin',
      'uaLabel',
      'region',
      'matchCode',
      'createdAt',
      'expiresAt',
    ])
  })

  it('旧响应夹带的 confirmer / 账号字段被忽略，不进入被签载荷', () => {
    const summary = createSignedSummary()
    const payload = parseSummaryPayload({
      ...summary.payload,
      confirmer: { userNameMasked: 'w***n' },
      userNameMasked: 'w***n',
      sig: summary.sig,
    })

    expect(payload).not.toBeNull()
    expect(Object.keys(payload ?? {})).toHaveLength(9)
    expect(payload).not.toHaveProperty('confirmer')
    expect(payload).not.toHaveProperty('userNameMasked')
    // 签名只覆盖固定 9 个展示字段：忽略额外键后仍可验签。
    expect(verifySummarySignature([summary.publicKey], payload!, summary.sig)).toBe(true)
  })

  it('签名正确时通过；篡改任意展示字段即失败', () => {
    const summary = createSignedSummary()
    const payload = parseSummaryPayload(summary.payload)!

    expect(verifySummarySignature([summary.publicKey], payload, summary.sig)).toBe(true)

    for (const field of ['origin', 'uaLabel', 'region', 'matchCode', 'expiresAt'] as const) {
      const tampered = { ...payload, [field]: field === 'expiresAt' ? NOW + 999_999 : 'tampered' }
      expect(verifySummarySignature([summary.publicKey], tampered, summary.sig), field).toBe(false)
    }
  })

  it('版本 / 类型 / 时间窗不合法时整份载荷不可用', () => {
    const summary = createSignedSummary()

    expect(parseSummaryPayload({ ...summary.payload, v: DESKTOP_SUMMARY_VERSION + 1 })).toBeNull()
    expect(parseSummaryPayload({ ...summary.payload, v: DESKTOP_SUMMARY_VERSION - 1 })).toBeNull()
    expect(parseSummaryPayload({ ...summary.payload, intentId: '' })).toBeNull()
    expect(parseSummaryPayload({ ...summary.payload, createdAt: 0 })).toBeNull()
    expect(parseSummaryPayload({ ...summary.payload, expiresAt: NOW - 10_000 })).toBeNull()
  })
})

describe('verifyDeviceSummary', () => {
  it('版本 / intent / challenge 匹配且未过期时返回已验签摘要', () => {
    const summary = createSignedSummary()
    const result = verifyDeviceSummary(
      { ...summary.payload, sig: summary.sig },
      {
        intentId: INTENT,
        challenge: CHALLENGE,
        publicKeys: [summary.publicKey],
        now: NOW,
      },
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summary.payload.matchCode).toBe('123456')
    expect(result.summary.sig).toBe(summary.sig)
    expect(result.summary.fingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('缺公钥 / challenge 不匹配 / 已过期 / 签名被换掉都 fail-closed', () => {
    const summary = createSignedSummary()
    const raw = { ...summary.payload, sig: summary.sig }

    expect(
      verifyDeviceSummary(raw, {
        intentId: INTENT,
        challenge: CHALLENGE,
        publicKeys: [],
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'public-key-unavailable' })

    expect(
      verifyDeviceSummary(raw, {
        intentId: INTENT,
        challenge: 'another-challenge',
        publicKeys: [summary.publicKey],
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'intent-mismatch' })

    expect(
      verifyDeviceSummary(raw, {
        intentId: INTENT,
        challenge: CHALLENGE,
        publicKeys: [summary.publicKey],
        now: NOW + 120_000,
      }),
    ).toEqual({ ok: false, reason: 'expired' })

    expect(
      verifyDeviceSummary(
        { ...summary.payload, origin: 'https://evil.example', sig: summary.sig },
        {
          intentId: INTENT,
          challenge: CHALLENGE,
          publicKeys: [summary.publicKey],
          now: NOW,
        },
      ),
    ).toEqual({ ok: false, reason: 'signature-invalid' })
  })
})

describe('fetchDeviceSummary', () => {
  const base = {
    intentId: INTENT,
    challenge: CHALLENGE,
    publicKeys: [] as string[],
    now: () => NOW,
  }

  it('读服务端 { code, data } 壳并验签成功', async () => {
    const summary = createSignedSummary()
    const result = await fetchDeviceSummary({
      ...base,
      endpoint: 'https://api.example.com/api/auth/device/intent/summary',
      publicKeys: [summary.publicKey],
      fetchImpl: fakeFetch(serverBody(summary)),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summary.payload.intentId).toBe(INTENT)
  })

  it('缺公钥 / 缺端点 / 非法参数不发请求', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response('{}')
    }) as unknown as typeof fetch

    expect(
      await fetchDeviceSummary({ ...base, endpoint: 'https://api.example.com', fetchImpl }),
    ).toMatchObject({ ok: false, reason: 'public-key-unavailable' })

    expect(
      await fetchDeviceSummary({
        ...base,
        endpoint: null,
        publicKeys: [createSignedSummary().publicKey],
        fetchImpl,
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-request' })

    expect(
      await fetchDeviceSummary({
        ...base,
        intentId: '',
        endpoint: 'https://api.example.com',
        publicKeys: [createSignedSummary().publicKey],
        fetchImpl,
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-request' })

    expect(calls).toBe(0)
  })

  it('http 错误 / 网络异常 / 非 JSON / 超大 body 都返回分类原因', async () => {
    const summary = createSignedSummary()
    const publicKeys = [summary.publicKey]
    const endpoint = 'https://api.example.com/api/auth/device/intent/summary'

    expect(
      await fetchDeviceSummary({
        ...base,
        endpoint,
        publicKeys,
        fetchImpl: fakeFetch({ code: 50000 }, { status: 500 }),
      }),
    ).toMatchObject({ ok: false, reason: 'http-error' })

    expect(
      await fetchDeviceSummary({
        ...base,
        endpoint,
        publicKeys,
        fetchImpl: (async () => {
          throw new Error('boom')
        }) as unknown as typeof fetch,
      }),
    ).toMatchObject({ ok: false, reason: 'network-error' })

    expect(
      await fetchDeviceSummary({
        ...base,
        endpoint,
        publicKeys,
        fetchImpl: fakeFetch('not json'),
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-response' })

    expect(
      await fetchDeviceSummary({
        ...base,
        endpoint,
        publicKeys,
        fetchImpl: fakeFetch('x'.repeat(DEVICE_SUMMARY_MAX_RESPONSE_BYTES + 1)),
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-response' })
  })
})

describe('resolveDeviceApiEndpoint', () => {
  it('显式 URL 优先且只接受 http(s)', () => {
    expect(
      resolveDeviceApiEndpoint(
        'https://www.walnut-admin.com',
        '/auth/device/intent/summary',
        'https://api.example.com/custom',
      ),
    ).toBe('https://api.example.com/custom')
    expect(
      resolveDeviceApiEndpoint(
        'https://www.walnut-admin.com',
        '/auth/device/intent/summary',
        'file:///etc/passwd',
      ),
    ).toBeNull()
  })

  it('上游无路径补 /api，带路径直接拼接（与 loopback 反代同口径）', () => {
    expect(resolveDeviceApiEndpoint('https://www.walnut-admin.com', '/auth/device/key')).toBe(
      'https://www.walnut-admin.com/api/auth/device/key',
    )

    expect(resolveDeviceApiEndpoint('http://127.0.0.1:3000/api/v1/', '/auth/device/key')).toBe(
      'http://127.0.0.1:3000/api/v1/auth/device/key',
    )
  })

  it('空 / 非法上游返回 null', () => {
    expect(resolveDeviceApiEndpoint(undefined, '/auth/device/key')).toBeNull()
    expect(resolveDeviceApiEndpoint('not a url', '/auth/device/key')).toBeNull()
    expect(resolveDeviceApiEndpoint('ftp://example.com', '/auth/device/key')).toBeNull()
  })
})
