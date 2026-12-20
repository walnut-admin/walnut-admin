import type { ISignRequestProfile } from '../sign-device-source'
import type { ISignV1VerifyInput } from '../sign-shared-types'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import { buildSignRaw } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { getSignFailureReason } from '../sign-observability'
import { SignV1Verifier } from '../sign-v1.verifier'

/**
 * v1 verifier 直接单测（不经过 Nest / Reflector / guard 门控）：
 * 裸 64hex HMAC、±5min、nonce 验签后写、ticket 仅 cookie 载体、双因子不降级、旧 native 头拒绝。
 */

const DEVICE_ID = 'v1-direct-device'
const UA = 'v1-direct-ua'
const AES = 'v1-direct-aes'
const NONCE = '0123456789abcdef0123456789abcdef'
const DERIVED = Buffer.alloc(32, 7)
const TICKET = 'v1-direct-ticket'
const DEFAULT_PATH = '/system/user/lock/read'

function createVerifier(
  options: {
    aesKey?: string | null
    deriveKey?: Buffer | null
    nonceRecorded?: boolean
  } = {},
) {
  const getAesKeyCache = vi.fn(async () => (options.aesKey === undefined ? AES : options.aesKey))
  const setNonceCache = vi.fn(async () => options.nonceRecorded ?? true)
  const getRsaPubKeyCache = vi.fn(async () => 'rsa-pub')
  const deriveApiSignKey = vi.fn(async () =>
    options.deriveKey === undefined ? DERIVED : options.deriveKey,
  )
  const validate = vi.fn(async () => undefined)
  const logger = { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() }
  const configService = {
    get: (key: string) => {
      if (key === 'app.api.prefix') return 'w'
      if (key === 'app.api.version') return 1
      return undefined
    },
  }
  const verifier = new SignV1Verifier(
    configService as never,
    { getAesKeyCache, setNonceCache } as never,
    { getRsaPubKeyCache } as never,
    { deriveApiSignKey } as never,
    { validate } as never,
    logger as unknown as Logger,
  )
  return {
    verifier,
    logger,
    getAesKeyCache,
    setNonceCache,
    getRsaPubKeyCache,
    deriveApiSignKey,
    validate,
  }
}

function buildRequest(
  options: {
    user?: { userId: string; sid: string } | null
    timestamp?: number
    nonce?: string
    path?: string
    method?: 'GET' | 'POST'
    headers?: Record<string, string>
    signOverride?: string
    omitSign?: boolean
  } = {},
) {
  const method = options.method ?? 'GET'
  const path = options.path ?? DEFAULT_PATH
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? NONCE
  const raw = buildSignRaw({ method, path, body: {}, timestamp, nonce, ua: UA })
  const sign =
    options.signOverride ??
    createHmac('sha256', options.user ? DERIVED : AES)
      .update(raw, 'utf8')
      .digest('hex')
  const headers: Record<string, string> = {
    'user-agent': UA,
    'x-timestamp': String(timestamp),
    'x-nonce': nonce,
    ...(options.omitSign === true ? {} : { 'x-sign': sign }),
    ...(options.headers ?? {}),
  }
  const req = {
    method,
    url: `/w/v1${path}`,
    body: {},
    headers,
    signedCookies: {
      [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID,
      [WalnutAdminConstCookieKeys.SIGN_TICKET]: TICKET,
    },
    user: options.user ?? null,
  } as unknown as IWalnutAdminExpressRequest
  return { req, path }
}

function buildInput(
  req: IWalnutAdminExpressRequest,
  path: string,
  profile: Partial<ISignRequestProfile> = {},
): ISignV1VerifyInput {
  return {
    req,
    clientType: 'admin-web',
    profile: { clientType: 'admin-web', native: false, source: 'default', ...profile },
    path,
    config: { mode: 'dual', requiredPaths: [], shadowSampleRate: 0 },
  }
}

describe('signV1Verifier：浏览器单因子', () => {
  it('合法 64hex + 同 UA raw → 通过；ticket 校验后取 aesKey，验签后才写 nonce', async () => {
    const { verifier, getAesKeyCache, setNonceCache, getRsaPubKeyCache, validate } =
      createVerifier()
    const { req, path } = buildRequest()

    await expect(verifier.verify(buildInput(req, path))).resolves.toBeUndefined()

    expect(getRsaPubKeyCache).toHaveBeenCalledWith(DEVICE_ID)
    expect(validate).toHaveBeenCalledWith(DEVICE_ID, TICKET, req)
    expect(getAesKeyCache).toHaveBeenCalledWith(DEVICE_ID)
    expect(setNonceCache).toHaveBeenCalledWith(NONCE)
    expect(setNonceCache.mock.invocationCallOrder[0]).toBeGreaterThan(
      getAesKeyCache.mock.invocationCallOrder[0]!,
    )
  })

  it('native 载体跳过 signTicket，UA 固定 MINIAPP_SIGN_UA 参与 raw', async () => {
    const { verifier, validate, deriveApiSignKey, setNonceCache } = createVerifier()
    const nativeDeviceId = 'd1_0123456789abcdef0123456789abcdef'
    const ts = Date.now()
    const raw = buildSignRaw({
      method: 'GET',
      path: DEFAULT_PATH,
      body: {},
      timestamp: ts,
      nonce: NONCE,
      ua: 'walnut-miniapp',
    })
    const sign = createHmac('sha256', DERIVED).update(raw, 'utf8').digest('hex')
    const req = {
      method: 'GET',
      url: `/w/v1${DEFAULT_PATH}`,
      body: {},
      headers: {
        'x-sign': sign,
        'x-nonce': NONCE,
        'x-timestamp': String(ts),
        'user-agent': 'ignored-native-ua',
        'x-device-id': nativeDeviceId,
      },
      signedCookies: {},
      user: { userId: 'native-user', sid: 'native-sid', ct: 'miniapp' },
      auth: {
        declaration: { clientType: 'miniapp', valid: true },
        subject: { deviceId: nativeDeviceId, clientType: 'miniapp' },
      },
    } as unknown as IWalnutAdminExpressRequest

    await expect(
      verifier.verify(
        buildInput(req, DEFAULT_PATH, {
          clientType: 'miniapp',
          native: true,
          source: 'access-token',
        }),
      ),
    ).resolves.toBeUndefined()
    expect(validate).not.toHaveBeenCalled()
    expect(deriveApiSignKey).toHaveBeenCalledWith('native-user', nativeDeviceId, 'native-sid', AES)
    expect(setNonceCache).toHaveBeenCalledWith(NONCE)
  })

  it('缺 X-Sign / 非 64hex（旧 v1 信封 / v2 信封）→ 40112，不查 RSA / ticket / aesKey', async () => {
    for (const options of [{ omitSign: true }, { signOverride: `v1.e1.${'a'.repeat(64)}` }]) {
      const { verifier, getRsaPubKeyCache, validate, getAesKeyCache } = createVerifier()
      const { req, path } = buildRequest(options)
      await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(getRsaPubKeyCache).not.toHaveBeenCalled()
      expect(validate).not.toHaveBeenCalled()
      expect(getAesKeyCache).not.toHaveBeenCalled()
    }
  })

  it('时间戳非法 / 越窗 → 40112（越窗标记 expired_or_time_window）；不写 nonce', async () => {
    const invalid = createVerifier()
    const bad = buildRequest({ headers: { 'x-timestamp': 'not-a-number' } })
    await expect(invalid.verifier.verify(buildInput(bad.req, bad.path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )

    const expired = createVerifier()
    const old = buildRequest({ timestamp: Date.now() - 6 * 60_000 })
    let thrown: unknown
    try {
      await expired.verifier.verify(buildInput(old.req, old.path))
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    expect(getSignFailureReason(thrown)).toBe('expired_or_time_window')
    expect(expired.setNonceCache).not.toHaveBeenCalled()
  })

  it('签名失配 → 40112，不写 nonce；摘要日志不含签名 / raw 原文', async () => {
    const { verifier, logger, setNonceCache } = createVerifier()
    const { req, path } = buildRequest()
    const valid = req.headers['x-sign'] as string
    req.headers['x-sign'] = `${valid.startsWith('0') ? '1' : '0'}${valid.slice(1)}`

    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCache).not.toHaveBeenCalled()
    const [message] = logger.error.mock.calls[0] as [string]
    expect(message).toContain('Sign guard: v1 signature mismatch (single-factor)')
    expect(message).not.toContain(valid)
  })

  it('aesKey 缺失 → 40113，reason=missing_signing_material，不写 nonce', async () => {
    const { verifier, setNonceCache } = createVerifier({ aesKey: null })
    const { req, path } = buildRequest()
    let thrown: unknown
    try {
      await verifier.verify(buildInput(req, path))
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(WalnutAdminExceptionExpiredSignature)
    expect(getSignFailureReason(thrown)).toBe('missing_signing_material')
    expect(setNonceCache).not.toHaveBeenCalled()
  })

  it('nonce 重放（SET NX 返回 false）→ 40112', async () => {
    const { verifier, setNonceCache } = createVerifier({ nonceRecorded: false })
    const { req, path } = buildRequest()
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCache).toHaveBeenCalledTimes(1)
  })

  it('native 请求携带旧 signKey 头 → 40112（不解析 / 不回落）', async () => {
    const { verifier } = createVerifier()
    const { req, path } = buildRequest({ headers: { 'x-sign-mode': 'native' } })
    await expect(
      verifier.verify(buildInput(req, path, { clientType: 'miniapp', native: true })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
  })
})

describe('signV1Verifier：已登录双因子', () => {
  it('单因子（aesKey）签名不能冒充已登录双因子 → 40112；不写 nonce', async () => {
    const { verifier, setNonceCache } = createVerifier()
    const { req, path } = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })
    // 按单因子 key 重签（buildRequest 的 user 分支用 DERIVED；这里覆盖成 AES 签名）
    const ts = Number(req.headers['x-timestamp'])
    const raw = buildSignRaw({
      method: 'GET',
      path,
      body: {},
      timestamp: ts,
      nonce: NONCE,
      ua: UA,
    })
    req.headers['x-sign'] = createHmac('sha256', AES).update(raw, 'utf8').digest('hex')

    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCache).not.toHaveBeenCalled()
  })

  it('双因子：deriveApiSignKey 出 key → HMAC 通过；派生失败不降级单因子 → 40112', async () => {
    const ok = createVerifier()
    const { req, path } = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })
    await expect(ok.verifier.verify(buildInput(req, path))).resolves.toBeUndefined()
    expect(ok.deriveApiSignKey).toHaveBeenCalledWith('u-1', DEVICE_ID, 's-1', AES)
    expect(ok.setNonceCache).toHaveBeenCalledWith(NONCE)

    const failed = createVerifier({ deriveKey: null })
    const second = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })
    await expect(
      failed.verifier.verify(buildInput(second.req, second.path)),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    expect(failed.setNonceCache).not.toHaveBeenCalled()
  })
})
