import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import {
  buildSignV2Raw,
  MINIAPP_SIGN_UA,
  SIGN_V2_EPOCH_MS,
  signV2EpochForTimestamp,
} from '@walnut/sign-sdk/protocol'
import { deriveSignV2RequestKey } from '@walnut/sign-sdk/request'
import { describe, expect, it, vi } from 'vitest'
import {
  buildBrowserSignHeaders,
  computeBrowserSignatureV2,
  deriveSignV2KeyWebCrypto,
} from './sign-engine'
import { MOBILE_REQUIRED_SUBTLE_METHODS, probeMobileWebCrypto } from './webcrypto'

/** 合法 base64 32B sessionKey（与服务端登录响应同形）。 */
const SESSION_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')
const AES_KEY = 'AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWw'
const TIMESTAMP = 1_760_000_000_000
const NONCE = 'a'.repeat(32)

/** v2 双因子 / 单因子 expected signature（Node crypto 独立复算）。 */
function nodeExpectedV2Signature(
  raw: string,
  timestamp: number,
  sessionKey: string | null = SESSION_KEY,
  aesKey = AES_KEY,
): string {
  const epoch = signV2EpochForTimestamp(timestamp)
  let key: Buffer
  if (sessionKey !== null) {
    const sessionKeyHash = createHash('sha256').update(Buffer.from(sessionKey, 'base64')).digest()
    key = Buffer.from(
      hkdfSync(
        'sha256',
        sessionKeyHash,
        Buffer.from(aesKey, 'utf8'),
        Buffer.from(`walnut-reqsign-v2:req:${epoch}`, 'utf8'),
        32,
      ),
    )
  } else {
    const aes = Buffer.from(aesKey, 'utf8')
    key = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(aes).digest(),
        aes,
        Buffer.from(`walnut-reqsign-v2:anon:req:${epoch}`, 'utf8'),
        32,
      ),
    )
  }
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

function expectedV2Raw(params: {
  method: string
  path: string
  query?: string
  body?: unknown
  timestamp?: number
  nonce?: string
  ua?: string
}): string {
  const timestamp = params.timestamp ?? TIMESTAMP
  const wire = params.body === undefined ? null : JSON.stringify(params.body)
  return buildSignV2Raw({
    method: params.method,
    path: params.path,
    ...(params.query === undefined ? {} : { query: params.query }),
    ...(wire === null ? {} : { contentType: 'application/json' }),
    bodySha256Hex: createHash('sha256')
      .update(wire ?? '', 'utf8')
      .digest('hex'),
    timestamp,
    nonce: params.nonce ?? NONCE,
    kid: `e${signV2EpochForTimestamp(timestamp)}`,
    ua: params.ua ?? MINIAPP_SIGN_UA,
  })
}

describe('mobile Sign v2 签名向量（与 admin / server 同口径）', () => {
  it('ua 固定 MINIAPP_SIGN_UA（walnut-miniapp）；canonical 由 @walnut/sign-sdk/protocol 生成', () => {
    expect(MINIAPP_SIGN_UA).toBe('walnut-miniapp')
    const raw = expectedV2Raw({
      method: 'post',
      path: '/auth/keys?b=2&a=1',
      body: { b: { d: 4, c: 3 }, a: 1 },
    })
    expect(raw.startsWith('v2\n')).toBe(true)
    expect(raw).toContain(`\n14:${MINIAPP_SIGN_UA}\n`)
  })

  it('v2 headers：X-Sign-Version: 2 + X-Sign: v2.<kid>.<hmac> + X-Timestamp/X-Nonce；无旧头', async () => {
    const headers = await buildBrowserSignHeaders({
      mode: 'webcrypto',
      method: 'GET',
      path: '/auth/permissions',
      sessionKey: SESSION_KEY,
      material: { aesKey: AES_KEY },
      timestamp: TIMESTAMP,
      nonce: NONCE,
    })

    expect(Object.keys(headers).sort()).toEqual([
      'X-Nonce',
      'X-Sign',
      'X-Sign-Version',
      'X-Timestamp',
    ])
    expect(headers['X-Sign-Version']).toBe('2')
    expect(headers['X-Timestamp']).toBe(String(TIMESTAMP))
    expect(headers['X-Nonce']).toBe(NONCE)
    const kid = `e${signV2EpochForTimestamp(TIMESTAMP)}`
    const raw = expectedV2Raw({ method: 'GET', path: '/auth/permissions' })
    const expected = nodeExpectedV2Signature(raw, TIMESTAMP)
    expect(headers['X-Sign']).toBe(`v2.${kid}.${expected}`)
    expect(headers['X-Sign']).toMatch(/^v2\.e\d+\.[0-9a-f]{64}$/)
    expect(headers).not.toHaveProperty('X-Sign-Mode')
    expect(headers).not.toHaveProperty('X-Sign-Key-Id')
  })

  it('v2 带 query / body 的 headers 与 Node 独立重算一致（含 params 预序列化后的 wire query）', async () => {
    const headers = await buildBrowserSignHeaders({
      mode: 'pure-js',
      method: 'POST',
      path: '/system/user/list',
      query: 'page=1&q=x+y',
      body: { filters: { active: true } },
      sessionKey: SESSION_KEY,
      material: { aesKey: AES_KEY, hkdfInfo: 'ignored-in-v2' },
      timestamp: TIMESTAMP,
      nonce: NONCE,
    })
    const raw = expectedV2Raw({
      method: 'POST',
      path: '/system/user/list',
      query: 'page=1&q=x+y',
      body: { filters: { active: true } },
    })
    expect(raw).toContain(`\n${Buffer.byteLength('/system/user/list')}:/system/user/list\n`)
    expect(raw).toContain(`\n${Buffer.byteLength('page=1&q=x+y')}:page=1&q=x+y\n`)
    expect(raw).toContain(
      `\n64:${createHash('sha256')
        .update(JSON.stringify({ filters: { active: true } }), 'utf8')
        .digest('hex')}\n`,
    )
    expect(raw).not.toContain('"filters"')
    expect(headers['X-Sign']).toBe(
      `v2.e${signV2EpochForTimestamp(TIMESTAMP)}.${nodeExpectedV2Signature(raw, TIMESTAMP)}`,
    )
  })

  it('v2 WebCrypto / pure-js 两条路径一致，且 HKDF 与 sign-sdk pure JS / Node 对拍', async () => {
    const raw = expectedV2Raw({
      method: 'POST',
      path: '/system/user/update',
      body: { profile: { name: '张三' } },
    })
    const epoch = signV2EpochForTimestamp(TIMESTAMP)
    const expected = nodeExpectedV2Signature(raw, TIMESTAMP)

    const pure = await computeBrowserSignatureV2(
      'pure-js',
      raw,
      SESSION_KEY,
      { aesKey: AES_KEY },
      epoch,
    )
    const web = await computeBrowserSignatureV2(
      'webcrypto',
      raw,
      SESSION_KEY,
      { aesKey: AES_KEY },
      epoch,
    )
    expect(pure).toBe(expected)
    expect(web).toBe(expected)

    const webKey = await deriveSignV2KeyWebCrypto(SESSION_KEY, AES_KEY, epoch)
    const pureKey = deriveSignV2RequestKey(SESSION_KEY, AES_KEY, epoch)
    expect(Array.from(webKey)).toEqual(Array.from(pureKey))
  })

  it('v2 单因子（无 sessionKey）：anon:req 域，与 Node / pure-js / webcrypto 一致', async () => {
    const raw = expectedV2Raw({ method: 'GET', path: '/auth/permissions' })
    const epoch = signV2EpochForTimestamp(TIMESTAMP)
    const expected = nodeExpectedV2Signature(raw, TIMESTAMP, null)
    await expect(
      computeBrowserSignatureV2('pure-js', raw, null, { aesKey: AES_KEY }, epoch),
    ).resolves.toBe(expected)
    await expect(
      computeBrowserSignatureV2('webcrypto', raw, '', { aesKey: AES_KEY }, epoch),
    ).resolves.toBe(expected)
    expect(SIGN_V2_EPOCH_MS).toBe(12 * 60 * 60 * 1000)
  })

  it('webCrypto 缺失 → 抛错，不静默回退 pure-js（即便纯 JS 实现可用）', async () => {
    const raw = expectedV2Raw({ method: 'GET', path: '/auth/permissions' })
    const epoch = signV2EpochForTimestamp(TIMESTAMP)
    const pureBefore = await computeBrowserSignatureV2(
      'pure-js',
      raw,
      SESSION_KEY,
      { aesKey: AES_KEY },
      epoch,
    )

    vi.stubGlobal('crypto', { subtle: undefined })
    try {
      await expect(
        computeBrowserSignatureV2('webcrypto', raw, SESSION_KEY, { aesKey: AES_KEY }, epoch),
      ).rejects.toThrow(/WebCrypto subtle is unavailable/)
    } finally {
      vi.unstubAllGlobals()
    }

    // 显式 pure-js 模式仍可用（模式由调用方决定；不因一次失败自动切换）。
    await expect(
      computeBrowserSignatureV2('pure-js', raw, SESSION_KEY, { aesKey: AES_KEY }, epoch),
    ).resolves.toBe(pureBefore)
  })

  it('webCrypto 存在但操作失败 → fail-closed 抛错（不回落纯 JS）', async () => {
    const raw = expectedV2Raw({ method: 'GET', path: '/auth/permissions' })
    const epoch = signV2EpochForTimestamp(TIMESTAMP)
    const realSubtle = globalThis.crypto.subtle
    const failing = Object.create(realSubtle) as SubtleCrypto
    failing.digest = (() =>
      Promise.reject(new Error('webcrypto exploded'))) as SubtleCrypto['digest']
    vi.stubGlobal('crypto', { subtle: failing })
    try {
      await expect(
        computeBrowserSignatureV2('webcrypto', raw, SESSION_KEY, { aesKey: AES_KEY }, epoch),
      ).rejects.toThrow('webcrypto exploded')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('webCrypto 能力探测（mobile WebView / 单测 host）', () => {
  const allMethods = Object.fromEntries(
    MOBILE_REQUIRED_SUBTLE_METHODS.map((method) => [method, () => undefined]),
  )

  it('secure context + 全部原语 + getRandomValues + TextEncoder → webcrypto', () => {
    const probe = probeMobileWebCrypto({
      isSecureContext: true,
      crypto: { subtle: allMethods, getRandomValues: () => undefined },
      TextEncoder,
      TextDecoder,
    })
    expect(probe.mode).toBe('webcrypto')
    expect(probe.missing).toEqual([])
    expect(probe.subtleMethods).toEqual([...MOBILE_REQUIRED_SUBTLE_METHODS])
  })

  it('isSecureContext=false → pure-js（即使 subtle 对象存在）', () => {
    const probe = probeMobileWebCrypto({
      isSecureContext: false,
      crypto: { subtle: allMethods, getRandomValues: () => undefined },
      TextEncoder,
      TextDecoder,
    })
    expect(probe.mode).toBe('pure-js')
  })

  it('缺 subtle / 缺任一 subtle 方法 / 缺 getRandomValues / 缺 TextEncoder → pure-js 且 missing 可诊断', () => {
    expect(
      probeMobileWebCrypto({
        isSecureContext: true,
        crypto: { getRandomValues: () => undefined },
        TextEncoder,
        TextDecoder,
      }).mode,
    ).toBe('pure-js')

    const { deriveBits: _drop, ...withoutDeriveBits } = allMethods
    const missingMethod = probeMobileWebCrypto({
      isSecureContext: true,
      crypto: { subtle: withoutDeriveBits, getRandomValues: () => undefined },
      TextEncoder,
      TextDecoder,
    })
    expect(missingMethod.mode).toBe('pure-js')
    expect(missingMethod.missing).toContain('subtle.deriveBits')

    const noRandom = probeMobileWebCrypto({
      isSecureContext: true,
      crypto: { subtle: allMethods },
      TextEncoder,
      TextDecoder,
    })
    expect(noRandom.mode).toBe('pure-js')
    expect(noRandom.missing).toContain('crypto.getRandomValues')

    const noText = probeMobileWebCrypto({
      isSecureContext: true,
      crypto: { subtle: allMethods, getRandomValues: () => undefined },
    })
    expect(noText.mode).toBe('pure-js')
    expect(noText.missing).toContain('TextEncoder/TextDecoder')
  })

  it('当前 Node 24 测试环境（subtle 完整）探测为 webcrypto', () => {
    const probe = probeMobileWebCrypto()
    expect(probe.hasSubtle).toBe(true)
    expect(probe.hasGetRandomValues).toBe(true)
    expect(probe.mode).toBe('webcrypto')
  })
})
