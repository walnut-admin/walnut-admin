import type { IWalnutAdminDesktopSummaryPayload } from '@walnut/contract/desktop'
import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { generateKeyPairSync, sign } from 'node:crypto'
import { DESKTOP_SUMMARY_VERSION } from '@walnut/contract/desktop'
import { describe, expect, it } from 'vitest'
import {
  buildSummarySigningText,
  DEVICE_SUMMARY_MAX_RESPONSE_BYTES,
  ensureDesktopSummaryUserAgent,
  fetchDeviceSummary,
  parseSummaryPayload,
  resolveDeviceApiEndpoint,
  resolveSummaryPublicKeys,
  resolveSummaryUserAgent,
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
/** 真实壳（安装版 0.2.8）规范化后的 UA：Chrome-like + `@walnut/desktop/<semver>`；isbot=false。 */
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @walnut/desktop/0.2.8 Chrome/156.0.8078.114 Safari/537.36'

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

describe('ensureDesktopSummaryUserAgent', () => {
  it('真实壳 UA 已含 @walnut/desktop/<semver> 时原样使用', () => {
    expect(ensureDesktopSummaryUserAgent(DESKTOP_UA, '0.2.8')).toBe(DESKTOP_UA)
    expect(ensureDesktopSummaryUserAgent(`  ${DESKTOP_UA}  `, '0.2.8')).toBe(DESKTOP_UA)
    // 版本参数不合法也不影响已带 token 的 UA
    expect(ensureDesktopSummaryUserAgent(DESKTOP_UA, 'not-a-semver')).toBe(DESKTOP_UA)
  })

  it('缺桌面 token 的 Chrome-like UA 会追加 @walnut/desktop/<version>（不改成纯 token）', () => {
    const chromeLike =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.114 Safari/537.36'
    const ensured = ensureDesktopSummaryUserAgent(chromeLike, '0.2.8')
    expect(ensured).toBe(`${chromeLike} @walnut/desktop/0.2.8`)
    expect(ensured.startsWith('Mozilla/5.0')).toBe(true)
    expect(ensured).not.toBe('@walnut/desktop/0.2.8')
  })

  it('空 UA / 非法版本不伪造 token', () => {
    expect(ensureDesktopSummaryUserAgent('', '0.2.8')).toBe('')
    expect(ensureDesktopSummaryUserAgent('   ', '0.2.8')).toBe('')
    const chromeLike = 'Mozilla/5.0 Chrome/156.0.0.0 Safari/537.36'
    expect(ensureDesktopSummaryUserAgent(chromeLike, 'dev')).toBe(chromeLike)
    expect(ensureDesktopSummaryUserAgent(chromeLike, '1.2')).toBe(chromeLike)
    expect(ensureDesktopSummaryUserAgent(chromeLike, '1.2.3../../evil')).toBe(chromeLike)
  })
})

describe('resolveSummaryUserAgent', () => {
  it('trim 后返回合法单行 UA；缺失 / 空白 / 控制字符 / 超长视为未提供', () => {
    expect(resolveSummaryUserAgent(DESKTOP_UA)).toBe(DESKTOP_UA)
    expect(resolveSummaryUserAgent(`  ${DESKTOP_UA}\t`)).toBe(DESKTOP_UA)
    expect(resolveSummaryUserAgent(undefined)).toBeUndefined()
    expect(resolveSummaryUserAgent('')).toBeUndefined()
    expect(resolveSummaryUserAgent('   ')).toBeUndefined()
    expect(resolveSummaryUserAgent('UA\r\nX: y')).toBeUndefined()
    expect(resolveSummaryUserAgent('x'.repeat(1_025))).toBeUndefined()
    expect(resolveSummaryUserAgent('x'.repeat(1_024))).toHaveLength(1_024)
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

  it('显式 userAgent 作为 user-agent 头发送；仍不带 cookie / AT / CAP / sign', async () => {
    const summary = createSignedSummary()
    const seen: { input: string; init: RequestInit }[] = []
    const fetchImpl = (async (input: string, init: RequestInit) => {
      seen.push({ input: String(input), init })
      return new Response(JSON.stringify(serverBody(summary)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const result = await fetchDeviceSummary({
      ...base,
      endpoint: 'https://api.example.com/api/auth/device/intent/summary',
      publicKeys: [summary.publicKey],
      userAgent: DESKTOP_UA,
      fetchImpl,
    })

    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.input).toBe('https://api.example.com/api/auth/device/intent/summary')
    expect(seen[0]?.init.method).toBe('POST')
    const headers = seen[0]?.init.headers as Record<string, string>
    // 精确到键集合：不会顺手带出 cookie / authorization / x-cap / x-sign 等凭据头。
    expect(headers).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      'x-client-type': 'admin-desktop',
      'user-agent': DESKTOP_UA,
    })
    expect(seen[0]?.init.credentials).toBe('omit')
    expect(seen[0]?.init.cache).toBe('no-store')
    expect(seen[0]?.init.redirect).toBe('error')
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({
      intentId: INTENT,
      challenge: CHALLENGE,
    })
  })

  it('未提供 / 空白 / 非法 userAgent 时不发 user-agent（运行时默认 UA 行为不变）', async () => {
    const summary = createSignedSummary()
    const headerSets: Record<string, string>[] = []
    const fetchImpl = (async (_input: string, init: RequestInit) => {
      headerSets.push(init.headers as Record<string, string>)
      return new Response(JSON.stringify(serverBody(summary)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const variants = [undefined, '', '   ', 'UA\r\nInjected: 1', 'x'.repeat(1_025)]
    for (const userAgent of variants) {
      const result = await fetchDeviceSummary({
        ...base,
        endpoint: 'https://api.example.com/api/auth/device/intent/summary',
        publicKeys: [summary.publicKey],
        ...(userAgent === undefined ? {} : { userAgent }),
        fetchImpl,
      })
      expect(result.ok).toBe(true)
    }

    expect(headerSets).toHaveLength(variants.length)
    for (const headers of headerSets) {
      expect(Object.keys(headers).sort()).toEqual(['accept', 'content-type', 'x-client-type'])
      expect(headers).not.toHaveProperty('user-agent')
      expect(headers).not.toHaveProperty('cookie')
      expect(headers).not.toHaveProperty('authorization')
    }
  })

  it('日志只含 reason + ref，不打印 UA 或请求内容', async () => {
    const summary = createSignedSummary()
    const logs: string[] = []
    await fetchDeviceSummary({
      ...base,
      endpoint: 'https://api.example.com/api/auth/device/intent/summary',
      publicKeys: [summary.publicKey],
      userAgent: DESKTOP_UA,
      fetchImpl: fakeFetch(serverBody(summary)),
      log: (message) => logs.push(message),
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^\[desktop\/device-summary\] verified ref=[0-9a-f]{16}$/)
    expect(logs.join('\n')).not.toContain('@walnut/desktop')
    expect(logs.join('\n')).not.toContain(INTENT)
    expect(logs.join('\n')).not.toContain(CHALLENGE)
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
