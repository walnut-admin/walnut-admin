import type { ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSign } from '../sign.guard'

/**
 * Round6：SignGuard 四端统一 browser-style（X-Sign 裸 64hex + X-Timestamp + X-Nonce）单测。
 * - 浏览器分支（G3/G4）保留：缺头 / 时间戳 / ticket 失配 / AES 缺失 / 双因子不降级；
 * - 新增：native（miniapp / mobile-app）走同一 browser 分支：deviceId 来自 AT 绑定的
 *   `x-device-id` header、raw UA 固定 `MINIAPP_SIGN_UA`、跳过 signTicket；
 * - 旧 native signKey（`v1.<kid>.<hmac>` / `X-Sign-Key-Id` / `X-Sign-Mode` / 策略 mode=session）
 *   一律 40112，不回落、不消费 nonce。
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
  deriveApiSignKey: ReturnType<typeof vi.fn>
  runWithLock: ReturnType<typeof vi.fn>
  setResponseCookie: ReturnType<typeof vi.fn>
}

interface CreateGuardOptions {
  signTicketCache?: string | null
  aesKey?: string | null
  deriveKey?: Buffer | null
  nonceRecorded?: boolean
  /** F-05：注入策略服务，断言 guard 原样透传声明（不自行解释端） */
  authPolicyService?: { evaluateSign: ReturnType<typeof vi.fn> }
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
    deriveApiSignKey: vi.fn(async () =>
      options.deriveKey === undefined ? NATIVE_DERIVED_KEY : options.deriveKey,
    ),
    runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
    setResponseCookie: vi.fn(),
  }

  const reflector = { getAllAndOverride: () => false }
  const cookieService = { setResponseCookie: mocks.setResponseCookie }
  const cacheRsaService = { getRsaPubKeyCache: vi.fn(async () => 'rsa-pub-key') }
  const configService = {
    // 与 app.config.ts 同口径：version 是数字（stripApiPrefix 自己拼 `v${version}`）
    get: (key: string) => (key === 'app.api.prefix' ? 'w' : 1),
  }
  const tokenService = { getAccessTokenExpireSeconds: () => 3600 }

  const guard = new WalnutAdminGuardSign(
    reflector as never,
    {
      getSignTicketCache: mocks.getSignTicketCache,
      setSignTicketCache: mocks.setSignTicketCache,
      getAesKeyCache: mocks.getAesKeyCache,
      setNonceCache: mocks.setNonceCache,
    } as never,
    cookieService as never,
    cacheRsaService as never,
    { deriveApiSignKey: mocks.deriveApiSignKey } as never,
    configService as never,
    { runWithLock: mocks.runWithLock } as never,
    tokenService as never,
    options.authPolicyService as never,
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
    expect(mocks.setNonceCache).toHaveBeenCalledWith(NATIVE_NONCE)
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
