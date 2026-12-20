import type { ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSignVersionUnsupported,
} from '@walnut-server/exceptions/business/auth'
import { buildSignRaw, buildSignV2Raw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSign } from '../sign.guard'

/**
 * Round6：SignGuard 四端统一 browser-style（X-Sign 裸 64hex + X-Timestamp + X-Nonce）单测。
 * - 浏览器分支（G3/G4）：缺头 / 时间戳 / ticket 失配 / AES 缺失 / 双因子不降级；
 * - native（miniapp / mobile-app）走同一分支：deviceId 来自 AT 绑定 `x-device-id`、raw UA 固定
 *   `MINIAPP_SIGN_UA`、跳过 signTicket；旧 native signKey / 旧头 / 策略 mode=session 一律 40112、
 *   不回落、不消费 nonce。
 * - Round8：未配置 app.signV2 = required（v1 sunset）；本文件 v1 用例由夹具显式 dual 运行，
 *   默认 required 用 `signV2: null` 断言；SEC-5 nonce 只在验签通过后写，失败签名不落 nonce，
 *   重放与并发仍只过一路。
 */

const DEVICE_ID = 'g3-unit-device'
const SIGN_TICKET = 'g3-unit-ticket'
const AES_KEY = 'g3-unit-aes-key'
const NONCE = 'a1b2c3d4e5f60718a1b2c3d4e5f60718'
const NATIVE_DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
const NATIVE_NONCE = 'fedcba9876543210fedcba9876543210'
const NATIVE_DERIVED_KEY = Buffer.alloc(32, 7)

interface SignGuardMocks {
  getSignTicketCache: ReturnType<typeof vi.fn>
  setSignTicketCache: ReturnType<typeof vi.fn>
  getAesKeyCache: ReturnType<typeof vi.fn>
  setNonceCache: ReturnType<typeof vi.fn>
  setNonceCacheV2: ReturnType<typeof vi.fn>
  setNonceCacheV3: ReturnType<typeof vi.fn>
  setNonceCacheV3Pre: ReturnType<typeof vi.fn>
  getPreAuthKeyCache: ReturnType<typeof vi.fn>
  deriveApiSignKey: ReturnType<typeof vi.fn>
  getAuthSessionKeyHash: ReturnType<typeof vi.fn>
  runWithLock: ReturnType<typeof vi.fn>
  setResponseCookie: ReturnType<typeof vi.fn>
}

interface CreateGuardOptions {
  signTicketCache?: string | null
  aesKey?: string | null
  deriveKey?: Buffer | null
  nonceRecorded?: boolean
  /** v2 nonce 是否记录成功（默认 true；false = 重放 / 已占用） */
  nonceV2Recorded?: boolean
  /** F-05：注入策略服务，断言 guard 原样透传声明（不自行解释端） */
  authPolicyService?: { evaluateSign: ReturnType<typeof vi.fn> }
  /**
   * app.signV2：
   * - 省略 = 夹具显式 `{ mode: 'dual' }`（保留既有 v1 双读用例；不是生产默认）；
   * - `null` = 不提供该键（还原真实默认 → required，v1 sunset）；
   * - 对象 = 原样透传（显式 dual / observe / required / off 用例）。
   */
  signV2?: { mode?: string; requiredPaths?: string[]; shadowSampleRate?: number } | null
  /** app.signV3（缺省 = off：拒 v3 → 40129）。 */
  signV3?: { mode?: string } | null
  /** getAuthSessionRecord 返回值（required 宽限判定；缺省 null）。 */
  session?: { createdAt?: number; sessionKeys?: { state?: string } } | null
  /** 本会话 MFA verified cache：true = 已完成；false/null = 未完成；'throw' = 读失败。 */
  mfaVerifiedCache?: boolean | null | 'throw'
  /** 不注入 cacheMfaService（模拟 DI 缺失 → fail-closed）。 */
  skipMfaCache?: boolean
}

function createGuard(options: CreateGuardOptions = {}): {
  guard: WalnutAdminGuardSign
  mocks: SignGuardMocks
} {
  const mocks = {
    getSignTicketCache: vi.fn(async () => options.signTicketCache ?? null),
    setSignTicketCache: vi.fn(async () => undefined),
    getAesKeyCache: vi.fn(async () => (options.aesKey === undefined ? AES_KEY : options.aesKey)),
    setNonceCache: vi.fn(async () => options.nonceRecorded ?? true),
    setNonceCacheV2: vi.fn(async () => options.nonceV2Recorded ?? true),
    setNonceCacheV3: vi.fn(async () => true),
    setNonceCacheV3Pre: vi.fn(async () => true),
    getPreAuthKeyCache: vi.fn(async () => null),
    getAuthSessionRecord: vi.fn(async () =>
      options.session === undefined ? null : options.session,
    ),
    getVerifiedCache: vi.fn(async () => {
      if (options.mfaVerifiedCache === 'throw') throw new Error('mfa cache down')
      return options.mfaVerifiedCache === true
    }),
    deriveApiSignKey: vi.fn(async () =>
      options.deriveKey === undefined ? NATIVE_DERIVED_KEY : options.deriveKey,
    ),
    getAuthSessionKeyHash: vi.fn(async () => Buffer.alloc(32, 9)),
    runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
    setResponseCookie: vi.fn(),
  }

  const reflector = { getAllAndOverride: () => false }
  const cookieService = { setResponseCookie: mocks.setResponseCookie }
  const cacheRsaService = { getRsaPubKeyCache: vi.fn(async () => 'rsa-pub-key') }
  const configService = {
    // 与 app.config.ts 同口径：version 是数字（stripApiPrefix 自己拼 `v${version}`）
    get: (key: string) => {
      if (key === 'app.api.prefix') return 'w'
      if (key === 'app.api.version') return 1
      if (key === 'app.signV2') {
        return options.signV2 === null ? undefined : (options.signV2 ?? { mode: 'dual' })
      }
      if (key === 'app.signV3') {
        return options.signV3 === null ? undefined : options.signV3
      }
      return undefined
    },
  }
  const tokenService = { getAccessTokenExpireSeconds: () => 3600 }

  const guard = new WalnutAdminGuardSign(
    reflector as never,
    {
      getSignTicketCache: mocks.getSignTicketCache,
      setSignTicketCache: mocks.setSignTicketCache,
      getAesKeyCache: mocks.getAesKeyCache,
      setNonceCache: mocks.setNonceCache,
      setNonceCacheV2: mocks.setNonceCacheV2,
      setNonceCacheV3: mocks.setNonceCacheV3,
      setNonceCacheV3Pre: mocks.setNonceCacheV3Pre,
      getPreAuthKeyCache: mocks.getPreAuthKeyCache,
    } as never,
    cookieService as never,
    cacheRsaService as never,
    {
      deriveApiSignKey: mocks.deriveApiSignKey,
      getAuthSessionKeyHash: mocks.getAuthSessionKeyHash,
      getAuthSessionRecord: mocks.getAuthSessionRecord,
    } as never,
    configService as never,
    { runWithLock: mocks.runWithLock } as never,
    tokenService as never,
    options.authPolicyService as never,
    undefined,
    options.skipMfaCache === true
      ? undefined
      : ({ getVerifiedCache: mocks.getVerifiedCache } as never),
  )

  return { guard, mocks }
}

interface RequestOptions {
  /** false = 不带 X-Sign 头 */
  sign?: boolean
  timestamp?: string
  nonce?: string
  ua?: string
  /** false = cookie jar 里没有 SIGN_TICKET */
  signTicketCookie?: boolean
  user?: { userId: string; sid: string } | null
}

function createContext(options: RequestOptions = {}): ExecutionContext {
  const headers: Record<string, string> = {}

  if (options.sign !== false) {
    headers['x-sign'] = 'a'.repeat(64)
  }
  if (options.ua !== '') {
    headers['user-agent'] = options.ua ?? 'g3-unit-ua'
  }
  headers['x-nonce'] = options.nonce ?? NONCE
  headers['x-timestamp'] = options.timestamp ?? String(Date.now())

  const signedCookies: Record<string, string> = {
    [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID,
  }
  if (options.signTicketCookie !== false) {
    signedCookies[WalnutAdminConstCookieKeys.SIGN_TICKET] = SIGN_TICKET
  }

  const request = {
    method: 'GET',
    url: '/w/v1/system/user/lock/read',
    body: {},
    headers,
    signedCookies,
    user: options.user ?? null,
  }

  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => function signGuardSpecHandler() {},
    getClass: () => class SignGuardSpecController {},
  } as unknown as ExecutionContext
}

/** 浏览器（admin）单因子签名头：raw 走请求 UA；与 sign.guard 同一 buildSignRaw */
function browserSingleFactorHeaders(
  opts: {
    timestamp?: number
    nonce?: string
    ua?: string
    url?: string
  } = {},
): Record<string, string> {
  const timestamp = opts.timestamp ?? Date.now()
  const nonce = opts.nonce ?? NONCE
  const ua = opts.ua ?? 'g3-unit-ua'
  const raw = buildSignRaw({
    method: 'GET',
    path: '/system/user/lock/read',
    body: {},
    timestamp,
    nonce,
    ua,
  })

  return {
    'x-sign': createHmac('sha256', AES_KEY).update(raw, 'utf8').digest('hex'),
    'x-timestamp': String(timestamp),
    'x-nonce': nonce,
  }
}

describe('sign guard G3：拒绝分支（头/时间戳/ticket/AES/timing-safe）', () => {
  it('缺 X-Sign 头 → 40112 InvalidSignature（extractRequestMetadata 先拦）', async () => {
    const { guard } = createGuard()

    await expect(guard.canActivate(createContext({ sign: false }))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('时间戳非数字（X-Timestamp）→ 40112（Number.isFinite 判定先于时间窗）', async () => {
    const { guard } = createGuard()

    await expect(
      guard.canActivate(createContext({ timestamp: 'g3-not-a-number' })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
  })

  it('ticket cookie 与缓存不一致 → 40112', async () => {
    const { guard } = createGuard({ signTicketCache: 'cached-ticket' })

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('aes key 缓存缺失（含 ticket 自动补发路径）→ 40113 ExpiredSignature', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: null, aesKey: null })

    await expect(
      guard.canActivate(createContext({ signTicketCookie: false })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionExpiredSignature)

    // ticket 缓存缺失走分布式锁生成新票（真实路径），随后才在 AES key 处失败
    expect(mocks.runWithLock).toHaveBeenCalledTimes(1)
    expect(mocks.setSignTicketCache).toHaveBeenCalledTimes(1)
  })

  it('timingSafeCompare 长度不等 → false → 40112（不再进入 timingSafeEqual）', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })

    // sign 头只有 8 位 vs 服务端 64 位 hex
    const context = createContext({ sign: true })
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
    request.headers['x-sign'] = 'deadbeef'

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('浏览器单因子正对照：合法 64hex + 同 UA raw + 合法 ticket → 20000', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const context = createContext()
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
    Object.assign(request.headers, browserSingleFactorHeaders())

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('浏览器请求带 x-device-id header 但无签名 cookie → 40112（不回落 header）', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const context = createContext()
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string>
      signedCookies: Record<string, string>
    }>()
    Object.assign(request.headers, browserSingleFactorHeaders())
    request.signedCookies[WalnutAdminConstCookieKeys.DEVICE_ID] = undefined as never
    request.headers['x-device-id'] = DEVICE_ID

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })
})

describe('sign guard：F-05 pre-auth 声明端透传', () => {
  it('sign guard：匿名 miniapp 声明原样传给 evaluateSign（不自行降为 admin-web 浏览器签名）', async () => {
    const declaration = {
      clientType: 'miniapp' as const,
      raw: 'miniapp',
      source: 'header' as const,
      valid: true,
    }
    const evaluateSign = vi.fn(async () => ({
      requireSign: false,
      mode: 'anonymous' as const,
      source: 'endpoint-free' as const,
      reason: 'endpoint_free' as const,
    }))
    const { guard } = createGuard({ authPolicyService: { evaluateSign } })
    const context = createContext()
    const request = context.switchToHttp().getRequest<Record<string, unknown>>()
    request.auth = { declaration }

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(evaluateSign).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'pre-auth',
        subject: null,
        declaration,
        isPostman: false,
      }),
    )
  })
})

describe('sign guard G4：已登录双因子派生失败不降级（P0-2）', () => {
  it('req.user 在场 + deriveApiSignKey 返回 null → 40112（不再回落单因子）', async () => {
    const { guard, mocks } = createGuard({
      signTicketCache: SIGN_TICKET,
      deriveKey: null,
    })
    const context = createContext({
      user: { userId: 'g4-user', sid: 'g4-sid' },
    })
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
    Object.assign(request.headers, browserSingleFactorHeaders())

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )

    expect(mocks.deriveApiSignKey).toHaveBeenCalledWith('g4-user', DEVICE_ID, 'g4-sid', AES_KEY)
  })

  it('req.user 缺失时仍走单因子（登录/握手端点不受影响）', async () => {
    const { guard, mocks } = createGuard({
      signTicketCache: SIGN_TICKET,
      deriveKey: null,
    })

    // 单因子签名与 mock 的 sign 头不匹配 → 40112，但派生腿未被调用即证明未走双因子
    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )

    expect(mocks.deriveApiSignKey).not.toHaveBeenCalled()
  })
})

/**
 * Round6 native：miniapp / mobile-app 走与 admin **同一 browser 分支**。
 * 差异只在 metadata 来源：deviceId = x-device-id header（须与 auth.subject.deviceId 一致）、
 * raw UA 固定 MINIAPP_SIGN_UA、无 signTicket cookie。旧 signKey 通道全部 40112。
 */
describe('sign guard native browser-only：miniapp / mobile-app', () => {
  type NativeClientType = 'miniapp' | 'mobile-app'

  interface NativeContextOptions {
    clientType?: NativeClientType
    timestamp?: number
    nonce?: string
    /** 签名 raw 使用的 UA（默认 MINIAPP_SIGN_UA） */
    signUa?: string
    /** 请求头 UA；null = 不发 UA 头（native 不依赖它） */
    requestUa?: string | null
    /** 覆盖 X-Sign 头（畸形 / v1 / 旧格式测试） */
    sign?: string
    /** 是否带 x-device-id header（默认 true） */
    withDeviceHeader?: boolean
    deviceHeader?: string
    /** auth.subject.deviceId（JWT 校验内核写入；默认 = header 值） */
    subjectDeviceId?: string | null
    /** 是否带 req.user（默认 true） */
    withUser?: boolean
    /** 附加/覆盖 headers（旧头 x-sign-key-id / x-sign-mode 等） */
    extraHeaders?: Record<string, string>
    /** 是否在 cookie jar 放 DEVICE_ID（验证 native 不读 cookie） */
    withCookieDeviceId?: string
    signedCookies?: Record<string, string>
    method?: 'GET' | 'POST'
    path?: string
    body?: unknown
    url?: string
  }

  function createNativeContext(options: NativeContextOptions = {}): {
    context: ExecutionContext
    nonce: string
    timestamp: number
  } {
    const clientType = options.clientType ?? 'miniapp'
    const timestamp = options.timestamp ?? Date.now()
    const nonce = options.nonce ?? NATIVE_NONCE
    const method = options.method ?? 'GET'
    const path = options.path ?? '/auth/permissions'
    const body = options.body
    const ua = options.signUa ?? MINIAPP_SIGN_UA
    const raw = buildSignRaw({ method, path, body, timestamp, nonce, ua })
    const sign =
      options.sign ?? createHmac('sha256', NATIVE_DERIVED_KEY).update(raw, 'utf8').digest('hex')

    const deviceHeader = options.deviceHeader ?? NATIVE_DEVICE_ID
    const headers: Record<string, string> = {
      'x-sign': sign,
      'x-nonce': nonce,
      'x-timestamp': String(timestamp),
    }
    if (options.requestUa !== null) {
      headers['user-agent'] = options.requestUa ?? 'g3-native-network-ua'
    }
    if (options.withDeviceHeader !== false) {
      headers['x-device-id'] = deviceHeader
    }
    Object.assign(headers, options.extraHeaders ?? {})

    const subjectDeviceId =
      options.subjectDeviceId === undefined ? deviceHeader : options.subjectDeviceId
    const auth = {
      declaration: { clientType, raw: clientType, source: 'header' as const, valid: true },
      subject: subjectDeviceId === null ? null : { deviceId: subjectDeviceId, clientType },
    }

    const signedCookies: Record<string, string> = { ...(options.signedCookies ?? {}) }
    if (options.withCookieDeviceId !== undefined) {
      signedCookies[WalnutAdminConstCookieKeys.DEVICE_ID] = options.withCookieDeviceId
    }

    const request = {
      method,
      url: options.url ?? `/w/v1${path}`,
      body: body ?? {},
      headers,
      signedCookies,
      auth,
      user:
        options.withUser === false
          ? null
          : { userId: 'native-user', sid: 'native-sid', ct: clientType },
    }

    return {
      context: {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => function signGuardNativeSpecHandler() {},
        getClass: () => class SignGuardNativeSpecController {},
      } as unknown as ExecutionContext,
      nonce,
      timestamp,
    }
  }

  it.each(['miniapp', 'mobile-app'] as const)(
    '%s 已登录：AT 绑定的 header + 固定 MINIAPP_SIGN_UA + 双因子 HMAC → 20000（无 cookie）',
    async (clientType) => {
      const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
      const { context } = createNativeContext({ clientType })

      await expect(guard.canActivate(context)).resolves.toBe(true)

      expect(mocks.deriveApiSignKey).toHaveBeenCalledWith(
        'native-user',
        NATIVE_DEVICE_ID,
        'native-sid',
        AES_KEY,
      )
      expect(mocks.setNonceCache).toHaveBeenCalledWith(NATIVE_NONCE)
      // native 无 cookie jar：不读 / 不写 signTicket
      expect(mocks.getSignTicketCache).not.toHaveBeenCalled()
      expect(mocks.setResponseCookie).not.toHaveBeenCalled()
    },
  )

  it('请求不带 user-agent 头也不影响 native（raw UA 固定 MINIAPP_SIGN_UA）', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({ requestUa: null })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('native 不读 cookie 里的 DEVICE_ID：同时带别的 cookie 设备仍以 header + AT 绑定为准', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const otherCookieDevice = 'd1_ffffffffffffffffffffffffffffffff'
    const { context } = createNativeContext({ withCookieDeviceId: otherCookieDevice })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(mocks.deriveApiSignKey).toHaveBeenCalledWith(
      'native-user',
      NATIVE_DEVICE_ID,
      'native-sid',
      AES_KEY,
    )
  })

  it('native 带一个坏的 SIGN_TICKET cookie 也不校验（显式跳过 ticket）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: 'cached-ticket' })
    const { context } = createNativeContext({
      signedCookies: { [WalnutAdminConstCookieKeys.SIGN_TICKET]: 'foreign-ticket' },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(mocks.getSignTicketCache).not.toHaveBeenCalled()
  })

  it('native 用请求 UA 签名（未用固定 MINIAPP_SIGN_UA）→ 40112', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({
      signUa: 'g3-native-network-ua',
      requestUa: 'g3-native-network-ua',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('旧 native signKey：X-Sign: v1.<kid>.<hmac> → 40112，不回落、不消费 nonce', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({
      sign: `v1.native-key-id.${'a'.repeat(64)}`,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
    expect(mocks.deriveApiSignKey).not.toHaveBeenCalled()
  })

  it('旧 native signKey：裸 hex + X-Sign-Key-Id → 40112（不回落 browser 分支）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({
      extraHeaders: { 'x-sign-key-id': 'native-key-id' },
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
  })

  it('旧 native signKey：X-Sign-Mode 头（即使签名本身合法）→ 40112', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({
      extraHeaders: { 'x-sign-mode': 'native' },
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
  })

  it('畸形 X-Sign（非 64hex）→ 40112', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    for (const sign of ['deadbeef', 'z'.repeat(64), `v2.kid.${'a'.repeat(64)}`]) {
      const { context } = createNativeContext({ sign })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
    }
  })

  it('native 缺 x-device-id header → 40112', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({ withDeviceHeader: false })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('native header 与 AT 绑定设备不一致（auth.subject.deviceId 不同）→ 40112', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({
      subjectDeviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.deriveApiSignKey).not.toHaveBeenCalled()
  })

  it('native 缺 auth.subject（未能证明 AT 与 header 绑定）→ 40112', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({ subjectDeviceId: null })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('匿名 native（无 AT + 仅 header）→ 40112（不做匿名 header-only 放行）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = createNativeContext({ withUser: false, subjectDeviceId: null })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.deriveApiSignKey).not.toHaveBeenCalled()
  })

  it('native 时间戳越窗 → 40112（browser 语义；不再是旧 native 的 40113）', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context, timestamp } = createNativeContext({ timestamp: Date.now() - 6 * 60 * 1000 })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(Date.now() - timestamp).toBeGreaterThan(5 * 60 * 1000)
  })

  it('native 缺 aesKey 握手态 → 40113 ExpiredSignature（与签名错误 40112 区分）', async () => {
    const { guard, mocks } = createGuard({
      signTicketCache: SIGN_TICKET,
      aesKey: null,
    })
    const { context } = createNativeContext()

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionExpiredSignature,
    )
    // SEC-5：40113 出在取 aesKey（验签之前）→ 不写 nonce（旧实现先记后验会烧掉 nonce 键）。
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
  })

  it('native nonce 重放（缓存已占用）→ 40112', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET, nonceRecorded: false })
    const { context } = createNativeContext()

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('旧策略对象返回 mode=session（legacy signKey 通道）→ 40112 fail-closed，不消费 nonce', async () => {
    const evaluateSign = vi.fn(async () => ({
      requireSign: true,
      mode: 'session' as const,
      source: 'client-policy' as const,
      reason: 'allowed' as const,
    }))
    const { guard, mocks } = createGuard({
      signTicketCache: SIGN_TICKET,
      authPolicyService: { evaluateSign },
    })
    const { context } = createNativeContext()

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
    expect(mocks.getAesKeyCache).not.toHaveBeenCalled()
  })

  it('浏览器 AT（admin-web）仅带 x-device-id header、无签名 cookie → 40112（浏览器不回落 header）', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const timestamp = Date.now()
    const nonce = 'aa11bb22cc33dd44ee55ff6600778899'
    const raw = buildSignRaw({
      method: 'GET',
      path: '/auth/permissions',
      timestamp,
      nonce,
      ua: 'g3-unit-ua',
    })
    const sign = createHmac('sha256', NATIVE_DERIVED_KEY).update(raw, 'utf8').digest('hex')
    const request = {
      method: 'GET',
      url: '/w/v1/auth/permissions',
      body: {},
      headers: {
        'x-sign': sign,
        'x-nonce': nonce,
        'x-timestamp': String(timestamp),
        'x-device-id': NATIVE_DEVICE_ID,
        'user-agent': 'g3-unit-ua',
      },
      signedCookies: {},
      auth: {
        declaration: null,
        subject: { deviceId: NATIVE_DEVICE_ID, clientType: 'admin-web' },
      },
      user: { userId: 'browser-user', sid: 'browser-sid', ct: 'admin-web' },
    }
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => function signGuardBrowserHeaderSpecHandler() {},
      getClass: () => class SignGuardBrowserHeaderSpecController {},
    } as unknown as ExecutionContext

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })
})

/**
 * Round7 Sign v2：显式版本分派 / 长度前缀 canonical（rawBody hash）/ epoch kid / 时间窗
 * past120+future60（40113）/ v2 nonce 命名空间 / 端点清单与灰度 / 无静默降级。
 */
describe('sign guard v2：版本 / canonical / kid / 时间窗 / 灰度', () => {
  const V2_UA = 'g3-unit-ua'
  const V2_DEFAULT_PATH = '/system/user/lock/read'
  const V2_SESSION_HASH = Buffer.alloc(32, 9)
  const EPOCH_MS = 12 * 60 * 60 * 1000

  interface V2ContextOptions {
    user?: {
      userId: string
      sid: string
      mfaVerified?: boolean
      mfaSetup?: boolean
    } | null
    nativeClientType?: 'miniapp' | 'mobile-app'
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    path?: string
    timestamp?: number
    nonce?: string
    ticketId?: string
    rawBody?: Buffer
    body?: unknown
    extraHeaders?: Record<string, string>
    versionHeader?: string | null
    signOverride?: string
    omitSign?: boolean
    kidOverride?: string
    sessionKeyHash?: Buffer | null
  }

  function v2Key(epoch: number, dual: boolean): Buffer {
    if (dual) {
      return Buffer.from(
        hkdfSync(
          'sha256',
          V2_SESSION_HASH,
          Buffer.from(AES_KEY, 'utf8'),
          Buffer.from(`walnut-reqsign-v2:req:${epoch}`, 'utf8'),
          32,
        ),
      )
    }
    const aes = Buffer.from(AES_KEY, 'utf8')
    return Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(aes).digest(),
        aes,
        Buffer.from(`walnut-reqsign-v2:anon:req:${epoch}`, 'utf8'),
        32,
      ),
    )
  }

  function toContext(request: Record<string, unknown>): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => function signGuardV2SpecHandler() {},
      getClass: () => class SignGuardV2SpecController {},
    } as unknown as ExecutionContext
  }

  function buildV2Context(options: V2ContextOptions = {}): {
    context: ExecutionContext
    request: Record<string, unknown>
    timestamp: number
    nonce: string
    kid: string
  } {
    const native = options.nativeClientType
    const method = options.method ?? 'GET'
    const fullPath = options.path ?? V2_DEFAULT_PATH
    const [pathOnly = '/', ...rest] = fullPath.split('?')
    const query = rest.length > 0 ? rest.join('?') : undefined
    const timestamp = options.timestamp ?? Date.now()
    const nonce = options.nonce ?? NONCE
    // kidOverride 同时决定派生 key 的 epoch：kid 白名单用例因此拿到「签名对该 kid 本身合法」的
    // 强反例（沿用 timestamp epoch key 时 HMAC 也不对，验签同样会拒，证明不了白名单这一层）。
    const epoch =
      options.kidOverride === undefined
        ? Math.floor(timestamp / EPOCH_MS)
        : Number(options.kidOverride.slice(1))
    const kid = options.kidOverride ?? `e${epoch}`
    const dual = options.user !== null && options.user !== undefined
    const ua = native ? MINIAPP_SIGN_UA : V2_UA
    const rawBody =
      options.rawBody ??
      (options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8'))
    const hasBody = rawBody !== undefined && rawBody.length > 0
    const bodySha256Hex = createHash('sha256')
      .update(rawBody ?? Buffer.alloc(0))
      .digest('hex')
    const raw = buildSignV2Raw({
      method,
      path: pathOnly || '/',
      ...(query === undefined ? {} : { query }),
      ...(hasBody ? { contentType: 'application/json' } : {}),
      bodySha256Hex,
      timestamp,
      nonce,
      kid,
      ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
      ua,
    })
    const hmac = createHmac('sha256', v2Key(epoch, dual)).update(raw).digest('hex')
    const headers: Record<string, string> = {
      'x-nonce': nonce,
      'x-timestamp': String(timestamp),
      'user-agent': native ? 'g3-native-network-ua' : V2_UA,
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
      ...(options.ticketId === undefined ? {} : { 'x-sign-ticket': options.ticketId }),
      ...(native ? { 'x-device-id': NATIVE_DEVICE_ID } : {}),
      ...(options.versionHeader === null ? {} : { 'x-sign-version': options.versionHeader ?? '2' }),
      ...(options.omitSign ? {} : { 'x-sign': options.signOverride ?? `v2.${kid}.${hmac}` }),
      ...(options.extraHeaders ?? {}),
    }
    const signedCookies: Record<string, string> = native
      ? {}
      : {
          [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID,
          [WalnutAdminConstCookieKeys.SIGN_TICKET]: SIGN_TICKET,
        }
    const rawUser =
      native === undefined
        ? (options.user ?? null)
        : options.user === undefined
          ? { userId: 'native-user', sid: 'native-sid' }
          : options.user
    const user =
      rawUser === null ? null : { ...rawUser, ...(native === undefined ? {} : { ct: native }) }
    const request: Record<string, unknown> = {
      method,
      url: `/w/v1${fullPath}`,
      body: options.body ?? {},
      headers,
      signedCookies,
      user,
      ...(rawBody === undefined ? {} : { rawBody }),
      ...(native === undefined
        ? {}
        : {
            auth: {
              declaration: {
                clientType: native,
                raw: native,
                source: 'header' as const,
                valid: true,
              },
              subject: { deviceId: NATIVE_DEVICE_ID, clientType: native },
            },
          }),
    }

    return { context: toContext(request), request, timestamp, nonce, kid }
  }

  /** v1 请求（旧端兼容 / 双读 / 端点清单用）：裸 hex + ±5min 语义。 */
  function buildV1Context(path: string, method: 'GET' | 'POST' = 'GET'): ExecutionContext {
    const timestamp = Date.now()
    const raw = buildSignRaw({
      method,
      path,
      timestamp,
      nonce: NONCE,
      ua: V2_UA,
    })
    const sign = createHmac('sha256', AES_KEY).update(raw, 'utf8').digest('hex')
    return toContext({
      method,
      url: `/w/v1${path}`,
      body: {},
      headers: {
        'x-sign': sign,
        'x-timestamp': String(timestamp),
        'x-nonce': NONCE,
        'user-agent': V2_UA,
      },
      signedCookies: {
        [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID,
        [WalnutAdminConstCookieKeys.SIGN_TICKET]: SIGN_TICKET,
      },
      user: null,
    })
  }

  it('v2 双因子：X-Sign-Version: 2 + v2.<kid>.<hmac>，rawBody hash canonical → 通过并挂 walnutSignV2', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context, request, kid, nonce } = buildV2Context({
      user: { userId: 'v2-user', sid: 'v2-sid' },
      method: 'POST',
      body: { a: 1, nested: { b: '中文' } },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(mocks.getAuthSessionKeyHash).toHaveBeenCalledWith('v2-user', DEVICE_ID, 'v2-sid')
    expect(mocks.deriveApiSignKey).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV2).toHaveBeenCalledWith(kid, nonce)
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
    // SEC-5：nonce 的 SET NX 晚于 aesKey 读取 + HMAC 比对（先验后记）。
    expect(mocks.setNonceCacheV2.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.getAesKeyCache.mock.invocationCallOrder[0]!,
    )
    expect(request.walnutSignV2).toMatchObject({
      version: 2,
      kid,
      epoch: expect.any(Number),
      factor: 'dual-factor',
      ticketId: '',
      aesKey: AES_KEY,
      nonce,
    })
    expect((request.walnutSignV2 as { sessionKeyHash: Buffer }).sessionKeyHash).toEqual(
      V2_SESSION_HASH,
    )
  })

  it('v2 单因子匿名：无 req.user → anon:req 域（非 v1 HMAC(aesKey)）→ 通过，factor=single-factor', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context, request } = buildV2Context({
      user: null,
      method: 'POST',
      body: { userName: 'admin' },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(request.walnutSignV2).toMatchObject({
      version: 2,
      factor: 'single-factor',
      sessionKeyHash: null,
    })
    expect(mocks.getAuthSessionKeyHash).not.toHaveBeenCalled()
  })

  it.each(['miniapp', 'mobile-app'] as const)(
    '%s v2：AT 绑定 x-device-id + 固定 MINIAPP_SIGN_UA，无 cookie / signTicket → 通过',
    async (nativeClientType) => {
      const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
      const { context, request } = buildV2Context({
        nativeClientType,
        user: { userId: 'native-user', sid: 'native-sid' },
        body: { a: 1 },
        method: 'POST',
      })

      await expect(guard.canActivate(context)).resolves.toBe(true)
      expect(request.walnutSignV2).toMatchObject({ factor: 'dual-factor', kid: expect.any(String) })
      expect(mocks.getSignTicketCache).not.toHaveBeenCalled()
    },
  )

  it('v2 时间窗：past 120s / future 60s 内通过；越窗 → 40113（仅时间窗，不消费 nonce）', async () => {
    const now = Date.now()
    const okPast = buildV2Context({ timestamp: now - 119_000 })
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(okPast.context),
    ).resolves.toBe(true)
    const okFuture = buildV2Context({ timestamp: now + 59_000 })
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(okFuture.context),
    ).resolves.toBe(true)

    const tooOld = buildV2Context({ timestamp: now - 121_000 })
    const oldGuard = createGuard({ signTicketCache: SIGN_TICKET })
    await expect(oldGuard.guard.canActivate(tooOld.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionExpiredSignature,
    )
    expect(oldGuard.mocks.setNonceCacheV2).not.toHaveBeenCalled()

    const tooFuture = buildV2Context({ timestamp: now + 61_000 })
    const futureGuard = createGuard({ signTicketCache: SIGN_TICKET })
    await expect(futureGuard.guard.canActivate(tooFuture.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionExpiredSignature,
    )
    expect(futureGuard.mocks.setNonceCacheV2).not.toHaveBeenCalled()
  })

  it('v2 时间窗精确边界：age=120000 / -60000 仍通过，120001 / -60001 → 40113（固定时钟，不消费 nonce）', async () => {
    // 既有用例只测 119s / 121s（两侧各留 1s 余量）：运算符 `>` / `<` 写成 `>=` / `<=` 时
    // 只差 1ms 的边界不会被抓到。这里用假时钟把「刚好贴合边界」钉死。
    const fixedNow = 1_800_000_000_000
    vi.useFakeTimers()
    try {
      vi.setSystemTime(fixedNow)
      for (const timestamp of [fixedNow - 120_000, fixedNow + 60_000]) {
        const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
        const { context } = buildV2Context({ timestamp })
        await expect(guard.canActivate(context)).resolves.toBe(true)
        expect(mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)
      }
      for (const timestamp of [fixedNow - 120_001, fixedNow + 60_001]) {
        const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
        const { context } = buildV2Context({ timestamp })
        await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
          WalnutAdminExceptionExpiredSignature,
        )
        expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('v2 非法时间戳格式 → 40112（不是 40113）', async () => {
    const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context, request } = buildV2Context()
    ;(request.headers as Record<string, string>)['x-timestamp'] = 'not-a-number'
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('v2 kid 白名单：旧 epoch kid / 未来 epoch kid → 40112；不消费 nonce', async () => {
    const now = Date.now()
    const epoch = Math.floor(now / EPOCH_MS)
    for (const kidOverride of [`e${epoch - 3}`, `e${epoch + 2}`, `e${epoch + 100}`]) {
      const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
      const { context } = buildV2Context({ timestamp: now, kidOverride })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
    }
  })

  it('v2 epoch 白名单边界：当前-1 的 kid 用其 epoch key 签当前时间戳仍可；current-2 / current+1 拒', async () => {
    // 服务端可接受集合是 current-1 / current / timestamp epoch（滚动窗口）；既有用例只测
    // epoch-3 / epoch+2 / epoch+100 这些明显越界值，没证明「相邻上一 epoch 真的被接受」。
    const current = Math.floor(Date.now() / EPOCH_MS)
    const prev = createGuard({ signTicketCache: SIGN_TICKET })
    const prevCtx = buildV2Context({ kidOverride: `e${current - 1}` })
    await expect(prev.guard.canActivate(prevCtx.context)).resolves.toBe(true)
    expect(prevCtx.request.walnutSignV2).toMatchObject({
      kid: `e${current - 1}`,
      epoch: current - 1,
    })

    for (const kidOverride of [`e${current - 2}`, `e${current + 1}`]) {
      const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
      const { context } = buildV2Context({ kidOverride })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
    }
  })

  it('v2 跨 epoch 边界：时钟在 epoch 末尾 10s、时间戳进入下一 epoch（窗口内）→ 接受下一 epoch kid；反向拒', async () => {
    const boundary = (Math.floor(Date.now() / EPOCH_MS) + 1) * EPOCH_MS
    const nearBoundary = boundary - 10_000
    const nextEpoch = boundary / EPOCH_MS
    vi.useFakeTimers()
    try {
      vi.setSystemTime(nearBoundary)
      // 客户端时间戳已进入下一 epoch（+30s 在 future 60s 窗内）→ ts epoch 进入白名单。
      const crossing = createGuard({ signTicketCache: SIGN_TICKET })
      const crossingCtx = buildV2Context({ timestamp: nearBoundary + 30_000 })
      await expect(crossing.guard.canActivate(crossingCtx.context)).resolves.toBe(true)
      expect(crossingCtx.request.walnutSignV2).toMatchObject({ epoch: nextEpoch })

      // 同一时刻、时间戳还在当前 epoch，却自选下一 epoch kid → 不在白名单 → 40112。
      const premature = createGuard({ signTicketCache: SIGN_TICKET })
      const prematureCtx = buildV2Context({ kidOverride: `e${nextEpoch}` })
      await expect(premature.guard.canActivate(prematureCtx.context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(premature.mocks.setNonceCacheV2).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('版本 / 形态不一致与未知版本一律 40112；不静默降级 v1、不消费 nonce', async () => {
    const cases: V2ContextOptions[] = [
      { versionHeader: '4' },
      { versionHeader: '02' },
      { versionHeader: '2.0' },
      { versionHeader: '2', signOverride: 'a'.repeat(64) },
      { versionHeader: '2', signOverride: `v1.e1.${'a'.repeat(64)}` },
      { versionHeader: null, signOverride: `v2.e41498.${'a'.repeat(64)}` },
      { versionHeader: '1', signOverride: `v2.e41498.${'a'.repeat(64)}` },
      { versionHeader: '2', omitSign: true },
    ]
    for (const options of cases) {
      const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
      const { context } = buildV2Context({ user: { userId: 'u', sid: 's' }, ...options })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
    }
  })

  it('v3 版本分派：SIGN_V3_MODE 缺省（off）→ 40129 v3_disabled（不是 40112；不消费 nonce）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const { context } = buildV2Context({
      user: { userId: 'u', sid: 's' },
      versionHeader: '3',
      signOverride: `v3.sk1-AAAAAAAAAAAAAAAA.${'A'.repeat(86)}`,
    })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSignVersionUnsupported,
    )
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
  })

  it('required 防降级（V3R-01 服务端状态口径）：仅 fresh pending 放行；post-MFA untrusted / active key / 超 5min / 缺 session / 缓存不可用 → 40125', async () => {
    const required = { signV3: { mode: 'required' }, signV2: { mode: 'required' } }
    const now = Date.now()
    const freshNone = { createdAt: now - 30_000, sessionKeys: { state: 'none' } }
    const userPending = { userId: 'u', sid: 's', mfaVerified: false, mfaSetup: true }

    // 1) V3R-01 核心：MFA 已完成（verified cache 命中）但 AT mfaVerified=false（设备不信任）→ 40125
    const postMfa = buildV2Context({ user: userPending })
    const postMfaGuard = createGuard({
      ...required,
      signTicketCache: SIGN_TICKET,
      session: freshNone,
      mfaVerifiedCache: true,
    })
    await expect(postMfaGuard.guard.canActivate(postMfa.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSessionKeyRequired,
    )
    expect(postMfaGuard.mocks.setNonceCacheV2).not.toHaveBeenCalled()

    // 2) 已登记 sk1（state active）+ mfaVerified=false → 不看 claims，state 直接拒 → 40125
    const activeKey = buildV2Context({ user: userPending })
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: { createdAt: now, sessionKeys: { state: 'active' } },
        mfaVerifiedCache: false,
      }).guard.canActivate(activeKey.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 3) pending 超过 5min → 40125（refresh 不续期 createdAt）
    const stale = buildV2Context({ user: userPending })
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: { createdAt: now - 6 * 60_000, sessionKeys: { state: 'none' } },
        mfaVerifiedCache: false,
      }).guard.canActivate(stale.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 4) 缺 session → 40125
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: null,
        mfaVerifiedCache: false,
      }).guard.canActivate(stale.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 5) MFA 已启用但 verified cache 不可用 / 读失败 / 未注入 → fail-closed 40125
    const pending = buildV2Context({ user: userPending })
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: freshNone,
        skipMfaCache: true,
      }).guard.canActivate(pending.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: freshNone,
        mfaVerifiedCache: 'throw',
      }).guard.canActivate(pending.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 6) 唯一宽限：fresh pending（state none + 5min 内 + 本会话 MFA 未完成）→ v2 放行
    const pendingGuard = createGuard({
      ...required,
      signTicketCache: SIGN_TICKET,
      session: freshNone,
      mfaVerifiedCache: false,
    })
    await expect(pendingGuard.guard.canActivate(pending.context)).resolves.toBe(true)
    expect(pendingGuard.mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)

    // 7) 未启用 MFA（mfaSetup=false）：fresh + state none 的短暂登记窗口仍放行（缓存不可用也可）
    const noMfa = buildV2Context({
      user: { userId: 'u', sid: 's', mfaVerified: false, mfaSetup: false },
    })
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: freshNone,
        skipMfaCache: true,
      }).guard.canActivate(noMfa.context),
    ).resolves.toBe(true)

    // 8) AT mfaVerified=true（设备信任）不再是放行依据：缓存命中 / state active 仍按服务端状态拒
    const trusted = buildV2Context({
      user: { userId: 'u', sid: 's', mfaVerified: true, mfaSetup: true },
    })
    await expect(
      createGuard({
        ...required,
        signTicketCache: SIGN_TICKET,
        session: freshNone,
        mfaVerifiedCache: true,
      }).guard.canActivate(trusted.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 9) pre-auth B2：required 下匿名 v2 → 40125 preauth_key_required（不走 session / MFA 判定）
    const anon = buildV2Context({ user: null })
    await expect(
      createGuard({ ...required, signTicketCache: SIGN_TICKET }).guard.canActivate(anon.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)
  })

  it('v3r-05：required 下 v1 一律 40112（即使 SIGN_V2_MODE=dual/observe）；非 required dual 仍按既有清单', async () => {
    // required + v2 dual / observe / required：v1 都被 v3 required 封堵
    for (const mode of ['dual', 'observe', 'required']) {
      const context = createContext()
      const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
      Object.assign(request.headers, browserSingleFactorHeaders())
      const { guard, mocks } = createGuard({
        signV3: { mode: 'required' },
        signV2: { mode },
        signTicketCache: SIGN_TICKET,
      })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCache).not.toHaveBeenCalled()
    }

    // 对照：v3 off + v2 dual 下，同一 v1 请求照旧通过（历史双读语义不变）
    {
      const context = createContext()
      const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
      Object.assign(request.headers, browserSingleFactorHeaders())
      const { guard } = createGuard({
        signV3: { mode: 'off' },
        signV2: { mode: 'dual' },
        signTicketCache: SIGN_TICKET,
      })
      await expect(guard.canActivate(context)).resolves.toBe(true)
    }

    // V3R-05 大小写/空白：`' OFF '` 归一为 v2 off → 强制 v3 off（与显式 'off' 同口径；
    // v2-off 回滚模式下 v1 恢复可用是既定语义，不再是「required 被绕过」）。
    for (const rawV2 of ['off', ' OFF ', 'Off']) {
      const context = createContext()
      const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
      Object.assign(request.headers, browserSingleFactorHeaders())
      const { guard } = createGuard({
        signV3: { mode: 'required' },
        signV2: { mode: rawV2 },
        signTicketCache: SIGN_TICKET,
      })
      await expect(guard.canActivate(context)).resolves.toBe(true)
    }
  })

  it('v2 携带退役旧头 X-Sign-Key-Id / X-Sign-Mode → 40112', async () => {
    const legacyCases: Array<Record<string, string>> = [
      { 'x-sign-key-id': 'kid' },
      { 'x-sign-mode': 'native' },
    ]
    for (const extraHeaders of legacyCases) {
      const { guard } = createGuard({ signTicketCache: SIGN_TICKET })
      const { context } = buildV2Context({ user: { userId: 'u', sid: 's' }, extraHeaders })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
    }
  })

  it('rawBody 是 hash 的唯一来源：篡改 rawBody（不改 body 对象）→ 40112；缺失 / 非 JSON → 40112', async () => {
    // 正对照：body {a:1} + rawBody '{"a":1}'
    const ok = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
    })
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(ok.context),
    ).resolves.toBe(true)

    // 同一 body 对象、rawBody 换成带空格 / 不同字节：hash 不同 → 40112（不重新 JSON.stringify）。
    const tampered = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
    })
    ;(tampered.request as { rawBody?: Buffer }).rawBody = Buffer.from('{ "a": 1 }', 'utf8')
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(tampered.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

    // 声明了 body（content-length > 0）但拿不到 rawBody → 40112（不猜 / 不 stringify）。
    const missingRaw = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      extraHeaders: { 'content-length': '7', 'content-type': 'application/json' },
    })
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(missingRaw.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

    // 非 application/json content-type + 非空 body → 40112（v2 只签 JSON / 空 body）。
    const textBody = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      rawBody: Buffer.from('hello', 'utf8'),
    })
    ;(textBody.request.headers as Record<string, string>)['content-type'] = 'text/plain'
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(textBody.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
  })

  it('v2 X-Sign-Ticket 原值进入 canonical 的 ticketId 并挂到上下文；改票 → 40112', async () => {
    const signed = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
      ticketId: 'st_unit_ticket_1',
    })
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(signed.context),
    ).resolves.toBe(true)
    expect(signed.request.walnutSignV2).toMatchObject({ ticketId: 'st_unit_ticket_1' })

    const swapped = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
      ticketId: 'st_unit_ticket_1',
    })
    ;(swapped.request.headers as Record<string, string>)['x-sign-ticket'] = 'st_other_ticket'
    await expect(
      createGuard({ signTicketCache: SIGN_TICKET }).guard.canActivate(swapped.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
  })

  it('v2 nonce 重放（缓存已占用，签名本身有效）→ 40112；判重延后到验签通过之后（SEC-5）', async () => {
    const { guard, mocks } = createGuard({
      signTicketCache: SIGN_TICKET,
      nonceV2Recorded: false,
    })
    const { context, request } = buildV2Context({ user: { userId: 'u', sid: 's' } })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    // 先完成 aesKey 读取 + HMAC 比对，再 SET NX；SET NX 失败（已占用）才 40112。
    expect(mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)
    expect(mocks.getAesKeyCache).toHaveBeenCalledTimes(1)
    expect(mocks.setNonceCacheV2.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.getAesKeyCache.mock.invocationCallOrder[0]!,
    )
    // 失败不挂已验签上下文（响应签名 / ticket / 审计不会把它当成功请求）。
    expect(request.walnutSignV2).toBeUndefined()
  })

  it('v2 已登录但会话不存在（sessionKeyHash=null）→ 40112，不回落单因子 / v1', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET, nonceV2Recorded: true })
    mocks.getAuthSessionKeyHash.mockResolvedValueOnce(null)
    const { context } = buildV2Context({ user: { userId: 'u', sid: 's' } })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('显式 dual / observe / required / off：保留 v1 双读回滚与 dual 高敏清单', async () => {
    // 显式 dual + 默认高敏清单：`/auth/keys` 的 v1 请求 → 40112（不消费 nonce / 不查 aesKey）
    const dualGuard = createGuard({ signTicketCache: SIGN_TICKET, signV2: { mode: 'dual' } })
    await expect(dualGuard.guard.canActivate(buildV1Context('/auth/keys'))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(dualGuard.mocks.setNonceCache).not.toHaveBeenCalled()

    // 普通端点：显式 dual 仍接受 v1（短双读）
    const normal = createGuard({ signTicketCache: SIGN_TICKET, signV2: { mode: 'dual' } })
    await expect(normal.guard.canActivate(buildV1Context('/'))).resolves.toBe(true)

    // observe：高敏端点也接受 v1（双读观察期）
    const observe = createGuard({
      signTicketCache: SIGN_TICKET,
      signV2: { mode: 'observe' },
    })
    await expect(observe.guard.canActivate(buildV1Context('/auth/keys'))).resolves.toBe(true)

    // required：普通端点也拒 v1，只收 v2
    const required = createGuard({
      signTicketCache: SIGN_TICKET,
      signV2: { mode: 'required' },
    })
    await expect(required.guard.canActivate(buildV1Context('/'))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    const requiredV2 = createGuard({
      signTicketCache: SIGN_TICKET,
      signV2: { mode: 'required' },
    })
    const v2ctx = buildV2Context({ user: { userId: 'u', sid: 's' } })
    await expect(requiredV2.guard.canActivate(v2ctx.context)).resolves.toBe(true)

    // off：回滚仅 v1 —— v2 请求被拒，v1 放行
    const off = createGuard({ signTicketCache: SIGN_TICKET, signV2: { mode: 'off' } })
    const offCtx = buildV2Context({ user: { userId: 'u', sid: 's' } })
    await expect(off.guard.canActivate(offCtx.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    const offV1 = createGuard({ signTicketCache: SIGN_TICKET, signV2: { mode: 'off' } })
    await expect(offV1.guard.canActivate(buildV1Context('/auth/keys'))).resolves.toBe(true)
  })

  it('生产默认（app.signV2 未配置 → required）：高敏与普通端点 v1 一律 40112 且不消费 nonce；v2 通过', async () => {
    for (const path of ['/', '/auth/keys', '/system/user/lock/read']) {
      const defaulted = createGuard({ signTicketCache: SIGN_TICKET, signV2: null })
      await expect(defaulted.guard.canActivate(buildV1Context(path)), path).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(defaulted.mocks.setNonceCache, `${path} 不写 v1 nonce`).not.toHaveBeenCalled()
      expect(defaulted.mocks.getAesKeyCache, `${path} 不取 aesKey`).not.toHaveBeenCalled()
    }

    const defaultedV2 = createGuard({ signTicketCache: SIGN_TICKET, signV2: null })
    const v2ctx = buildV2Context({ user: { userId: 'u', sid: 's' } })
    await expect(defaultedV2.guard.canActivate(v2ctx.context)).resolves.toBe(true)
    expect(defaultedV2.mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)
  })

  it('env 覆盖清单：SIGN_V2_REQUIRED_PATHS 通配 / 空清单 / 非法 mode fail-closed 为 required', async () => {
    const custom = createGuard({
      signTicketCache: SIGN_TICKET,
      signV2: { mode: 'dual', requiredPaths: ['/system/user/*'] },
    })
    await expect(
      custom.guard.canActivate(buildV1Context('/system/user/lock/read')),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    const overridden = createGuard({
      signTicketCache: SIGN_TICKET,
      signV2: { mode: 'dual', requiredPaths: [] },
    })
    await expect(overridden.guard.canActivate(buildV1Context('/auth/keys'))).resolves.toBe(true)
    const invalidMode = createGuard({
      signTicketCache: SIGN_TICKET,
      signV2: { mode: 'duall' },
    })
    await expect(invalidMode.guard.canActivate(buildV1Context('/'))).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('影子采样：命中时写 readiness 观测日志（wouldPassV2=true）且不改变 v1 放行；默认采样率 0 不写', async () => {
    // 旧断言只有「不抛错 / 仍放行」—— 影子分支整个删掉也照样绿。这里断言观测日志真的写出。
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    try {
      const sampled = createGuard({
        signTicketCache: SIGN_TICKET,
        signV2: { mode: 'observe', shadowSampleRate: 1 },
      })
      await expect(sampled.guard.canActivate(buildV1Context('/'))).resolves.toBe(true)
      const shadowLines = logSpy.mock.calls
        .map(([message]) => String(message))
        .filter((line) => line.includes('Sign guard shadow:'))
      expect(shadowLines).toHaveLength(1)
      expect(shadowLines[0]).toContain('version=1 wouldPassV2=true reason=ok')

      logSpy.mockClear()
      const notSampled = createGuard({
        signTicketCache: SIGN_TICKET,
        signV2: { mode: 'observe' },
      })
      await expect(notSampled.guard.canActivate(buildV1Context('/'))).resolves.toBe(true)
      expect(
        logSpy.mock.calls.some(([message]) => String(message).includes('Sign guard shadow:')),
      ).toBe(false)
    } finally {
      logSpy.mockRestore()
    }
  })

  // ============================================================
  // SEC-5：nonce 后置到验签成功之后（失败签名不烧 nonce；重放/并发仍只过一路）
  // ============================================================
  it('sec-5 v1：无效签名 → 40112，不写 nonce（SET NX 发生在 HMAC 比对之后）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const context = createContext()
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
    Object.assign(request.headers, browserSingleFactorHeaders())
    const valid = request.headers['x-sign']!
    request.headers['x-sign'] = `${valid.startsWith('0') ? '1' : '0'}${valid.slice(1)}`

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    // 已走到验签（取了 aesKey 并比对失败），但 nonce 没有被写。
    expect(mocks.getAesKeyCache).toHaveBeenCalledTimes(1)
    expect(mocks.setNonceCache).not.toHaveBeenCalled()
  })

  it('sec-5 v1：有效签名 → 验签通过后写 nonce（晚于取 aesKey / 签名计算）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const context = createContext()
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>()
    Object.assign(request.headers, browserSingleFactorHeaders())

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(mocks.setNonceCache).toHaveBeenCalledTimes(1)
    expect(mocks.setNonceCache).toHaveBeenCalledWith(NONCE)
    expect(mocks.setNonceCache.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.getAesKeyCache.mock.invocationCallOrder[0]!,
    )
  })

  it('sec-5 v1 并发同 nonce + 有效签名：SET NX 只放行一路，另一路 40112', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    mocks.setNonceCache
      .mockReturnValueOnce(Promise.resolve(true))
      .mockReturnValueOnce(Promise.resolve(false))

    const results = await Promise.allSettled([
      guard.canActivate(buildV1Context('/')),
      guard.canActivate(buildV1Context('/')),
    ])

    expect(mocks.getAesKeyCache).toHaveBeenCalledTimes(2)
    expect(mocks.setNonceCache).toHaveBeenCalledTimes(2)
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((item) => item.status === 'rejected')
    expect(rejected).toHaveLength(1)
    for (const item of rejected) {
      expect(item.reason).toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    }
  })

  it('sec-5 v2：无效签名 → 40112，不写 nonce；同 nonce 的有效签名随后仍可通过', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    const bad = buildV2Context({ user: { userId: 'u', sid: 's' } })
    const badHeaders = bad.request.headers as Record<string, string>
    const [prefix, kid, hmac] = badHeaders['x-sign']!.split('.')
    badHeaders['x-sign'] = `${prefix}.${kid}.${hmac!.startsWith('0') ? '1' : '0'}${hmac!.slice(1)}`

    await expect(guard.canActivate(bad.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    // 已取 aesKey 并完成 HMAC 比对（失败），但 nonce 键没有落。
    expect(mocks.getAesKeyCache).toHaveBeenCalledTimes(1)
    expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()

    const good = buildV2Context({
      user: { userId: 'u', sid: 's' },
      nonce: bad.nonce,
      timestamp: bad.timestamp,
    })
    await expect(guard.canActivate(good.context)).resolves.toBe(true)
    expect(mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)
    expect(mocks.setNonceCacheV2).toHaveBeenCalledWith(good.kid, good.nonce)
  })

  it('sec-5 v2 并发同 nonce + 有效签名：SET NX 只放行一路，其余 40112（原子判重保留）', async () => {
    const { guard, mocks } = createGuard({ signTicketCache: SIGN_TICKET })
    mocks.setNonceCacheV2
      .mockReturnValueOnce(Promise.resolve(true))
      .mockReturnValueOnce(Promise.resolve(false))
      .mockReturnValueOnce(Promise.resolve(false))
    const timestamp = Date.now()
    const nonce = 'bc'.repeat(16)

    const results = await Promise.allSettled([
      guard.canActivate(
        buildV2Context({ user: { userId: 'u', sid: 's' }, nonce, timestamp }).context,
      ),
      guard.canActivate(
        buildV2Context({ user: { userId: 'u', sid: 's' }, nonce, timestamp }).context,
      ),
      guard.canActivate(
        buildV2Context({ user: { userId: 'u', sid: 's' }, nonce, timestamp }).context,
      ),
    ])

    expect(mocks.getAesKeyCache).toHaveBeenCalledTimes(3)
    expect(mocks.setNonceCacheV2).toHaveBeenCalledTimes(3)
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((item) => item.status === 'rejected')
    expect(rejected).toHaveLength(2)
    for (const item of rejected) {
      expect(item.reason).toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    }
  })
})
