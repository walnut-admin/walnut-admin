import type { ISignVerifyInput, WalnutAdminSignV2ExpressRequest } from '../sign-shared-types'
import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import {
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
} from '@walnut-server/security/sign/sign-v2'
import { buildSignV2Raw } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { SignV2Verifier } from '../sign-v2.verifier'

/**
 * v2 verifier 直接单测（不经过 Nest / Reflector / guard 版本门控）：
 * canonical v2（rawBody hash）/ kid epoch / 时间窗 / 单双因子 / 验签后写 nonce /
 * body 失败与缺 aesKey 的异常映射 / 上下文挂载时机。
 */

const DEVICE_ID = 'v2-direct-device'
const UA = 'v2-direct-ua'
const AES = 'v2-direct-aes'
const NONCE = 'a1b2c3d4e5f60718a1b2c3d4e5f60718'
const TICKET = 'v2-direct-ticket'
const SESSION_HASH = Buffer.alloc(32, 9)
const EPOCH_MS = 12 * 60 * 60 * 1000
const DEFAULT_PATH = '/system/user/lock/read'

function createVerifier(
  options: {
    aesKey?: string | null
    nonceRecorded?: boolean
    sessionKeyHash?: Buffer | null
  } = {},
) {
  const getAesKeyCache = vi.fn(async () => (options.aesKey === undefined ? AES : options.aesKey))
  const setNonceCacheV2 = vi.fn(async () => options.nonceRecorded ?? true)
  const getRsaPubKeyCache = vi.fn(async () => 'rsa-pub')
  const getAuthSessionKeyHash = vi.fn(async () =>
    options.sessionKeyHash === undefined ? SESSION_HASH : options.sessionKeyHash,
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
  const verifier = new SignV2Verifier(
    configService as never,
    { getAesKeyCache, setNonceCacheV2 } as never,
    { getRsaPubKeyCache } as never,
    { getAuthSessionKeyHash } as never,
    { validate } as never,
    logger as unknown as Logger,
  )
  return {
    verifier,
    logger,
    getAesKeyCache,
    setNonceCacheV2,
    getRsaPubKeyCache,
    getAuthSessionKeyHash,
    validate,
  }
}

interface BuildOptions {
  user?: { userId: string; sid: string } | null
  timestamp?: number
  nonce?: string
  path?: string
  method?: 'GET' | 'POST'
  body?: unknown
  rawBody?: Buffer
  ticketId?: string
  extraHeaders?: Record<string, string>
  signOverride?: string
  omitSign?: boolean
  epochOverride?: number
}

function buildRequest(options: BuildOptions = {}) {
  const method = options.method ?? 'GET'
  const path = options.path ?? DEFAULT_PATH
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? NONCE
  const epoch = options.epochOverride ?? Math.floor(timestamp / EPOCH_MS)
  const kid = `e${epoch}`
  const rawBody =
    options.rawBody ??
    (options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8'))
  const hasBody = rawBody !== undefined && rawBody.length > 0
  const bodySha256Hex = createHash('sha256')
    .update(rawBody ?? Buffer.alloc(0))
    .digest('hex')
  const raw = buildSignV2Raw({
    method,
    path,
    ...(hasBody ? { contentType: 'application/json' } : {}),
    bodySha256Hex,
    timestamp,
    nonce,
    kid,
    ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
    ua: UA,
  })
  const key = options.user
    ? deriveSignV2RequestKey({ authSessionKeyHash: SESSION_HASH, aesKey: AES, epoch })
    : deriveSignV2AnonymousRequestKey(AES, epoch)
  const hmac = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  const headers: Record<string, string> = {
    'x-sign-version': '2',
    'x-nonce': nonce,
    'x-timestamp': String(timestamp),
    'user-agent': UA,
    ...(hasBody ? { 'content-type': 'application/json' } : {}),
    ...(options.ticketId === undefined ? {} : { 'x-sign-ticket': options.ticketId }),
    ...(options.omitSign === true ? {} : { 'x-sign': options.signOverride ?? `v2.${kid}.${hmac}` }),
    ...(options.extraHeaders ?? {}),
  }
  const req = {
    method,
    url: `/w/v1${path}`,
    body: options.body ?? {},
    headers,
    signedCookies: {
      [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID,
      [WalnutAdminConstCookieKeys.SIGN_TICKET]: TICKET,
    },
    user: options.user ?? null,
    ...(rawBody === undefined ? {} : { rawBody }),
  } as unknown as WalnutAdminSignV2ExpressRequest
  return { req, path, kid, epoch, timestamp, nonce }
}

function buildInput(req: IWalnutAdminExpressRequest, path: string): ISignVerifyInput {
  return {
    req,
    clientType: 'admin-web',
    profile: { clientType: 'admin-web', native: false, source: 'default' },
    path,
  }
}

describe('signV2Verifier：匿名单因子 / 双因子', () => {
  it('匿名单因子：通过并挂 walnutSignV2；验签后写 nonce；不查 sessionKeyHash', async () => {
    const { verifier, getAesKeyCache, setNonceCacheV2, getAuthSessionKeyHash, validate } =
      createVerifier()
    const { req, path, kid, epoch, nonce } = buildRequest({ method: 'POST', body: { a: 1 } })

    await expect(verifier.verify(buildInput(req, path))).resolves.toBeUndefined()

    expect(getAuthSessionKeyHash).not.toHaveBeenCalled()
    expect(validate).toHaveBeenCalledWith(DEVICE_ID, TICKET, req)
    expect(setNonceCacheV2).toHaveBeenCalledWith(kid, nonce)
    expect(setNonceCacheV2.mock.invocationCallOrder[0]).toBeGreaterThan(
      getAesKeyCache.mock.invocationCallOrder[0]!,
    )
    expect(req.walnutSignV2).toMatchObject({
      version: 2,
      kid,
      epoch,
      factor: 'single-factor',
      ticketId: '',
      aesKey: AES,
      sessionKeyHash: null,
      nonce,
    })
  })

  it('双因子：getAuthSessionKeyHash → derive → HMAC 通过并挂 sessionKeyHash', async () => {
    const { verifier, getAuthSessionKeyHash, setNonceCacheV2 } = createVerifier()
    const { req, path, kid } = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })

    await expect(verifier.verify(buildInput(req, path))).resolves.toBeUndefined()

    expect(getAuthSessionKeyHash).toHaveBeenCalledWith('u-1', DEVICE_ID, 's-1')
    expect(setNonceCacheV2).toHaveBeenCalledWith(kid, NONCE)
    expect(req.walnutSignV2).toMatchObject({
      version: 2,
      factor: 'dual-factor',
      sessionKeyHash: SESSION_HASH,
    })
  })

  it('已登录但会话不存在（sessionKeyHash=null）→ 40112，不回落单因子 / 不写 nonce', async () => {
    const { verifier, setNonceCacheV2 } = createVerifier({ sessionKeyHash: null })
    const { req, path } = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
    expect(req.walnutSignV2).toBeUndefined()
  })

  it('x-sign-ticket 原值进入 canonical ticketId 并挂到上下文', async () => {
    const { verifier } = createVerifier()
    const { req, path } = buildRequest({ ticketId: 'st_direct_ticket' })
    await expect(verifier.verify(buildInput(req, path))).resolves.toBeUndefined()
    expect(req.walnutSignV2).toMatchObject({ ticketId: 'st_direct_ticket' })
  })
})

describe('signV2Verifier：元数据 / 信封 / 时间窗 / kid', () => {
  it('缺 X-Sign / 非 v2 信封 / 旧 signKey 头 → 40112，不查 RSA / aesKey', async () => {
    const cases: BuildOptions[] = [
      { omitSign: true },
      { signOverride: 'a'.repeat(64) },
      { signOverride: `v1.e1.${'a'.repeat(64)}` },
      { extraHeaders: { 'x-sign-key-id': 'kid' } },
      { extraHeaders: { 'x-sign-mode': 'native' } },
    ]
    for (const options of cases) {
      const { verifier, getRsaPubKeyCache, getAesKeyCache } = createVerifier()
      const { req, path } = buildRequest(options)
      await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(getRsaPubKeyCache).not.toHaveBeenCalled()
      expect(getAesKeyCache).not.toHaveBeenCalled()
    }
  })

  it('时间戳非法 → 40112；越窗（past 120s / future 60s 外）→ 40113，不写 nonce', async () => {
    const invalid = createVerifier()
    const bad = buildRequest()
    ;(bad.req.headers as Record<string, string>)['x-timestamp'] = 'not-a-number'
    await expect(invalid.verifier.verify(buildInput(bad.req, bad.path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )

    for (const timestamp of [Date.now() - 121_000, Date.now() + 61_000]) {
      const expired = createVerifier()
      const { req, path } = buildRequest({ timestamp })
      await expect(expired.verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
        WalnutAdminExceptionExpiredSignature,
      )
      expect(expired.setNonceCacheV2).not.toHaveBeenCalled()
    }
  })

  it('kid 不在 current / previous / timestamp epoch 白名单 → 40112，不消费 nonce', async () => {
    const { verifier, setNonceCacheV2 } = createVerifier()
    const epoch = Math.floor(Date.now() / EPOCH_MS)
    const { req, path } = buildRequest({ epochOverride: epoch + 2 })
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
  })

  it('nonce 非 32hex / 缺 user-agent → 40112', async () => {
    const badNonce = createVerifier()
    const first = buildRequest({ nonce: 'short' })
    await expect(
      badNonce.verifier.verify(buildInput(first.req, first.path)),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

    const badUa = createVerifier()
    const second = buildRequest()
    delete (second.req.headers as Record<string, string>)['user-agent']
    await expect(badUa.verifier.verify(buildInput(second.req, second.path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('缺设备 cookie → 40112；旧头 / 缺来源不回落 header', async () => {
    const { verifier, getRsaPubKeyCache } = createVerifier()
    const { req, path } = buildRequest()
    ;(req.signedCookies as Record<string, string>)[WalnutAdminConstCookieKeys.DEVICE_ID] =
      undefined as never
    ;(req.headers as Record<string, string>)['x-device-id'] = DEVICE_ID
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(getRsaPubKeyCache).not.toHaveBeenCalled()
  })
})

describe('signV2Verifier：body / 签名 / nonce 后置', () => {
  it('声明了 body 但缺 rawBody → 40112（raw body unavailable），不写 nonce', async () => {
    const { verifier, logger, setNonceCacheV2 } = createVerifier()
    const { req, path } = buildRequest({
      extraHeaders: { 'content-length': '7', 'content-type': 'application/json' },
    })
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Sign guard: v2 raw body unavailable'),
    )
  })

  it('非空 body 但 content-type 非 JSON → 40112（日志带归一后的 got 值）', async () => {
    const { verifier, logger, setNonceCacheV2 } = createVerifier()
    const { req, path } = buildRequest({
      rawBody: Buffer.from('hello', 'utf8'),
      extraHeaders: { 'content-type': 'text/plain; charset=utf-8' },
    })
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(
        'Sign guard: v2 only supports application/json bodies (got=text/plain',
      ),
    )
  })

  it('rawBody 被篡改（body 对象不变）→ 40112；不写 nonce', async () => {
    const { verifier, setNonceCacheV2 } = createVerifier()
    const { req, path } = buildRequest({ method: 'POST', body: { a: 1 } })
    ;(req as { rawBody?: Buffer }).rawBody = Buffer.from('{ "a": 1 }', 'utf8')
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
  })

  it('hmac 失配 → 40112，不写 nonce；错误日志只打摘要', async () => {
    const { verifier, logger, setNonceCacheV2 } = createVerifier()
    const { req, path } = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })
    const sign = (req.headers as Record<string, string>)['x-sign']!
    const [prefix, kid, hmac] = sign.split('.')
    ;(req.headers as Record<string, string>)['x-sign'] =
      `${prefix}.${kid}.${hmac!.startsWith('0') ? '1' : '0'}${hmac!.slice(1)}`
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
    expect(req.walnutSignV2).toBeUndefined()
    const [message] = logger.error.mock.calls[0] as [string]
    expect(message).toContain('Sign guard: v2 signature mismatch (dual-factor')
    expect(message).not.toContain(hmac!)
  })

  it('nonce 重放（SET NX 返回 false）→ 40112，且不挂已验签上下文', async () => {
    const { verifier, setNonceCacheV2, getAesKeyCache } = createVerifier({ nonceRecorded: false })
    const { req, path } = buildRequest({ user: { userId: 'u-1', sid: 's-1' } })
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(getAesKeyCache).toHaveBeenCalledTimes(1)
    expect(setNonceCacheV2).toHaveBeenCalledTimes(1)
    expect(req.walnutSignV2).toBeUndefined()
  })

  it('aesKey 缺失 → 40113（missing_signing_material），不写 nonce', async () => {
    const { verifier, setNonceCacheV2, logger } = createVerifier({ aesKey: null })
    const { req, path } = buildRequest()
    await expect(verifier.verify(buildInput(req, path))).rejects.toBeInstanceOf(
      WalnutAdminExceptionExpiredSignature,
    )
    expect(setNonceCacheV2).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      'Sign guard: AES key not found for device=v2-direct-device',
    )
  })
})
