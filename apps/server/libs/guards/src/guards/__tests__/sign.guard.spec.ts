import type { ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import { RequestHeaders } from '@walnut/contract/http'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSign } from '../sign.guard'

/**
 * G3 / G4（guard 分支覆盖补齐批）：sign.guard 的拒绝分支单测 ——
 * - G3：必需头缺失、时间戳非数字、ticket cookie 与缓存不一致 40112、AES key 缓存缺失
 * 40113、timingSafeCompare 长度不等 → false（40112）；
 * - G4：已登录（req.user 在场）时双因子派生失败 → 40112（不降级单因子）。
 * HTTP 级已由 guard-matrix.api-spec 覆盖「签名篡改 / 时间窗 / nonce / ticket 自动签发」，
 * 这里补的是需要精确构造缓存态、在 HTTP 上要么不可达要么依赖外部时序的分支。
 */

const DEVICE_ID = 'g3-unit-device'
const SIGN_TICKET = 'g3-unit-ticket'
const AES_KEY = 'g3-unit-aes-key'
const NONCE = 'a1b2c3d4e5f60718a1b2c3d4e5f60718'

interface SignGuardMocks {
  getSignTicketCache: ReturnType<typeof vi.fn>
  setSignTicketCache: ReturnType<typeof vi.fn>
  getAesKeyCache: ReturnType<typeof vi.fn>
  setNonceCache: ReturnType<typeof vi.fn>
  deriveApiSignKey: ReturnType<typeof vi.fn>
  runWithLock: ReturnType<typeof vi.fn>
}

interface CreateGuardOptions {
  signTicketCache?: string | null
  aesKey?: string | null
  deriveKey?: Buffer | null
  nonceRecorded?: boolean
  /** F-05：注入策略服务，断言 guard 原样透传声明（不自行解释端） */
  authPolicyService?: { evaluateSign: ReturnType<typeof vi.fn> }
  /** native 分支的 signKey 校验结果（undefined = 按 signKey 重算 HMAC；未给 signKey 时恒 true） */
  nativeKeyValid?: boolean
  /** native 分支（miniapp / mobile-app 共用通道）单测的 signKey：给值时按真实 HMAC 校验 raw */
  nativeSignKey?: string
}

function createGuard(options: CreateGuardOptions = {}): {
  guard: WalnutAdminGuardSign
  mocks: SignGuardMocks & {
    verifySignKey: ReturnType<typeof vi.fn>
  }
} {
  const mocks = {
    getSignTicketCache: vi.fn(async () => options.signTicketCache ?? null),
    setSignTicketCache: vi.fn(async () => undefined),
    getAesKeyCache: vi.fn(async () => (options.aesKey === undefined ? AES_KEY : options.aesKey)),
    setNonceCache: vi.fn(async () => options.nonceRecorded ?? true),
    deriveApiSignKey: vi.fn(async () =>
      options.deriveKey === undefined ? Buffer.alloc(32, 7) : options.deriveKey,
    ),
    runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
    verifySignKey: vi.fn(
      async (input: { raw: string; signature: string }) =>
        options.nativeKeyValid ??
        (options.nativeSignKey === undefined
          ? true
          : createHmac('sha256', options.nativeSignKey).update(input.raw, 'utf8').digest('hex') ===
            input.signature),
    ),
  }

  const reflector = { getAllAndOverride: () => false }
  const cookieService = { setResponseCookie: vi.fn() }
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
    options.nativeKeyValid === undefined && options.nativeSignKey === undefined
      ? undefined
      : ({ verify: mocks.verifySignKey } as never),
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
    headers[RequestHeaders.SIGN.toLowerCase()] = 'a'.repeat(64)
  }
  if (options.ua !== '') {
    headers[RequestHeaders.USER_AGENT.toLowerCase()] = options.ua ?? 'g3-unit-ua'
  }
  headers[RequestHeaders.NONCE.toLowerCase()] = options.nonce ?? NONCE
  headers[RequestHeaders.TIMESTAMP.toLowerCase()] = options.timestamp ?? String(Date.now())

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
    request.headers[RequestHeaders.SIGN.toLowerCase()] = 'deadbeef'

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

    await expect(
      guard.canActivate(
        createContext({
          user: { userId: 'g4-user', sid: 'g4-sid' },
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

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
 * 小程序 native 分支（D-MP-4）：per-session signKey + HMAC-SHA256，
 * raw 的 UA 段固定 `MINIAPP_SIGN_UA`。**不回落该浏览器分支**。
 */
describe('sign guard native：miniapp signKey / nonce / 时间戳', () => {
  const NATIVE_SIGN_KEY = 'native-sign-key-32-bytes-base64url'
  const NATIVE_DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
  const NATIVE_NONCE = 'fedcba9876543210fedcba9876543210'

  function createNativeContext(
    options: {
      timestamp?: number
      nonce?: string
      /** 覆盖原始 X-Sign 头（畸形格式测试；给了就不按 signFormat 自动组签名） */
      sign?: string
      /** 'v1'（默认）：X-Sign=v1.<kid>.<hmac>，默认不发 Mode / KeyId；'legacy'：旧五头 */
      signFormat?: 'v1' | 'legacy'
      /** 信封 / 旧头使用的 kid；缺省 'native-key-id' */
      signKeyId?: string
      /** 额外发送的 X-Sign-Key-Id 头（v1 下用于「一致 / 冲突」测试；null = 不发） */
      legacyKeyId?: string | null
      /** legacy 格式是否发送 X-Sign-Key-Id（默认 true；false = 缺旧 KeyId 测试） */
      withKeyId?: boolean
      withUser?: boolean
      clientType?: 'miniapp' | 'mobile-app' | 'admin-web' | 'admin-desktop'
      /** X-Sign-Mode 头值；undefined = 按格式默认（v1 不发 / legacy 发 miniapp），null = 显式不发 */
      signMode?: 'miniapp' | 'native' | 'browser' | 'other' | null
      ua?: string
      signKey?: string
      path?: string
    } = {},
  ): ExecutionContext {
    const timestamp = options.timestamp ?? Date.now()
    const nonce = options.nonce ?? NATIVE_NONCE
    const path = options.path ?? '/auth/wechat/status'
    const ua = options.ua ?? MINIAPP_SIGN_UA
    const signFormat = options.signFormat ?? 'v1'
    const signKeyId = options.signKeyId ?? 'native-key-id'
    const signMode =
      options.signMode === undefined
        ? signFormat === 'legacy'
          ? 'miniapp'
          : null
        : options.signMode
    const raw = buildSignRaw({
      method: 'GET',
      path,
      timestamp,
      nonce,
      ua,
    })
    const hmac = createHmac('sha256', options.signKey ?? NATIVE_SIGN_KEY)
      .update(raw, 'utf8')
      .digest('hex')
    const sign = options.sign ?? (signFormat === 'v1' ? `v1.${signKeyId}.${hmac}` : hmac)

    const headers: Record<string, string> = {
      'x-sign': sign,
      'x-nonce': nonce,
      'x-timestamp': String(timestamp),
      'x-device-id': NATIVE_DEVICE_ID,
    }
    if (signMode !== null) {
      headers['x-sign-mode'] = signMode
    }
    if (options.legacyKeyId !== undefined) {
      if (options.legacyKeyId !== null) {
        headers['x-sign-key-id'] = options.legacyKeyId
      }
    } else if (signFormat === 'legacy' && options.withKeyId !== false) {
      headers['x-sign-key-id'] = signKeyId
    }

    const request = {
      method: 'GET',
      url: `/w/v1${path}`,
      body: {},
      headers,
      signedCookies: {},
      user:
        options.withUser === false
          ? null
          : { userId: 'native-user', sid: 'native-sid', ct: options.clientType ?? 'miniapp' },
    }

    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => function signGuardNativeSpecHandler() {},
      getClass: () => class SignGuardNativeSpecController {},
    } as unknown as ExecutionContext
  }

  it('v1 最小三头（无 Mode / 无 KeyId）→ 通过，kid 取自信封并消费 nonce', async () => {
    const { guard, mocks } = createGuard({ nativeKeyValid: true })

    const context = createNativeContext()
    const headers = context.switchToHttp().getRequest<{ headers: Record<string, string> }>().headers
    expect(headers['x-sign-mode']).toBeUndefined()
    expect(headers['x-sign-key-id']).toBeUndefined()
    expect(headers['x-sign']).toMatch(/^v1\.native-key-id\.[0-9a-f]{64}$/)

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(mocks.verifySignKey).toHaveBeenCalledWith({
      signKeyId: 'native-key-id',
      signature: expect.any(String),
      raw: expect.stringContaining('ua=walnut-miniapp'),
      userId: 'native-user',
      deviceId: NATIVE_DEVICE_ID,
      sessionId: 'native-sid',
    })
    expect(mocks.setNonceCache).toHaveBeenCalledWith(NATIVE_NONCE)
  })

  it('旧格式缺 X-Sign-Key-Id → 40112（不落浏览器分支）', async () => {
    const { guard, mocks } = createGuard({ nativeKeyValid: true })

    await expect(
      guard.canActivate(createNativeContext({ signFormat: 'legacy', withKeyId: false })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    expect(mocks.verifySignKey).not.toHaveBeenCalled()
  })

  it('signKey 不属于该用户/设备/会话 → 40112', async () => {
    const { guard } = createGuard({ nativeKeyValid: false })

    await expect(guard.canActivate(createNativeContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('签名 / signKey 校验失败 → 40112', async () => {
    const { guard } = createGuard({ nativeKeyValid: false })

    await expect(guard.canActivate(createNativeContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('timestamp 超出 5 分钟窗口 → 40113', async () => {
    const { guard } = createGuard({ nativeKeyValid: true })

    await expect(
      guard.canActivate(createNativeContext({ timestamp: Date.now() - 6 * 60 * 1000 })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionExpiredSignature)
  })

  it('未来时间戳仍在 ±5 分钟窗口内 → 通过（nonce TTL 必须覆盖这段剩余窗口）', async () => {
    const { guard, mocks } = createGuard({ nativeKeyValid: true })

    await expect(
      guard.canActivate(createNativeContext({ timestamp: Date.now() + 4 * 60 * 1000 })),
    ).resolves.toBe(true)
    expect(mocks.setNonceCache).toHaveBeenCalledWith(NATIVE_NONCE)
  })

  it('未来时间戳超出 5 分钟窗口 → 40113', async () => {
    const { guard } = createGuard({ nativeKeyValid: true })

    await expect(
      guard.canActivate(createNativeContext({ timestamp: Date.now() + 6 * 60 * 1000 })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionExpiredSignature)
  })

  it('nonce 重放（缓存已占用）→ 40112', async () => {
    const { guard, mocks } = createGuard({ nativeKeyValid: true, nonceRecorded: false })

    await expect(guard.canActivate(createNativeContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.setNonceCache).toHaveBeenCalled()
  })

  it('req.user 缺失（未认证的 native 请求）→ 40112', async () => {
    const { guard } = createGuard({ nativeKeyValid: true })

    await expect(
      guard.canActivate(createNativeContext({ withUser: false })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
  })

  it('miniAppSignService 未装配 → fail-closed 40112（不允许无签名继续）', async () => {
    const { guard } = createGuard()

    await expect(guard.canActivate(createNativeContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('k7c：admin×miniapp AT + x-sign-mode=native → 走共用的 miniapp 通道（UA 固定）', async () => {
    const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

    await expect(
      guard.canActivate(
        createNativeContext({
          clientType: 'miniapp',
          signMode: 'native',
          ua: MINIAPP_SIGN_UA,
          signKey: NATIVE_SIGN_KEY,
          path: '/auth/permissions',
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.verifySignKey).toHaveBeenCalledWith({
      signKeyId: 'native-key-id',
      signature: expect.any(String),
      raw: expect.stringContaining('ua=walnut-miniapp'),
      userId: 'native-user',
      deviceId: NATIVE_DEVICE_ID,
      sessionId: 'native-sid',
    })
  })

  it('k7c：admin×miniapp 的 x-sign-mode=miniapp 仍是兼容别名（通道由 AT ct 决定）', async () => {
    const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

    await expect(
      guard.canActivate(
        createNativeContext({
          clientType: 'miniapp',
          signMode: 'miniapp',
          ua: MINIAPP_SIGN_UA,
          signKey: NATIVE_SIGN_KEY,
        }),
      ),
    ).resolves.toBe(true)
    expect(mocks.verifySignKey).toHaveBeenCalledTimes(1)
  })

  /**
   * M1：C 端 APP（mobile-app）与 miniapp 共用同一 native 通道。
   * 通道只由 AT `ct` 决定 —— 声明头不能选通道，浏览器端也不能借 native 头绕过。
   */
  describe('mobile-app native 通道（与 miniapp 共用 UA / signKey）', () => {
    it('mobile-app AT + miniapp UA + native → 通过，且走 miniapp 共用通道', async () => {
      const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

      await expect(
        guard.canActivate(
          createNativeContext({
            clientType: 'mobile-app',
            signMode: 'native',
            ua: MINIAPP_SIGN_UA,
            signKey: NATIVE_SIGN_KEY,
            path: '/auth/permissions',
          }),
        ),
      ).resolves.toBe(true)

      expect(mocks.verifySignKey).toHaveBeenCalledWith({
        signKeyId: 'native-key-id',
        signature: expect.any(String),
        raw: expect.stringContaining('ua=walnut-miniapp'),
        userId: 'native-user',
        deviceId: NATIVE_DEVICE_ID,
        sessionId: 'native-sid',
      })
    })

    it('mobile-app 用非 native 通道 UA 签名 → 40112（通道 UA 不串用）', async () => {
      const { guard } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

      await expect(
        guard.canActivate(
          createNativeContext({
            clientType: 'mobile-app',
            signMode: 'native',
            ua: 'walnut-legacy-mobile',
            signKey: NATIVE_SIGN_KEY,
          }),
        ),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
    })

    it('mobile-app 的共用通道服务未装配 → fail-closed 40112（不回落其它通道）', async () => {
      const { guard, mocks } = createGuard({})

      await expect(
        guard.canActivate(createNativeContext({ clientType: 'mobile-app', signMode: 'native' })),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

      expect(mocks.verifySignKey).not.toHaveBeenCalled()
    })

    it.each(['admin-web', 'admin-desktop'] as const)(
      '浏览器 AT（%s）带 native 头 → 不进入 native 分支（40112）',
      async (clientType) => {
        const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

        await expect(
          guard.canActivate(
            createNativeContext({
              clientType,
              signMode: 'native',
              ua: MINIAPP_SIGN_UA,
              signKey: NATIVE_SIGN_KEY,
            }),
          ),
        ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

        expect(mocks.verifySignKey).not.toHaveBeenCalled()
      },
    )
  })

  /**
   * 请求头精简（Round 3）：默认最小三头 `X-Sign: v1.<kid>.<hmac>` / `X-Nonce` / `X-Timestamp`；
   * 旧五头（`X-Sign-Mode` + `X-Sign-Key-Id` + 裸 hex `X-Sign`）在兼容窗口继续接受。
   */
  describe('x-Sign 双解析（v1 信封 / 旧格式兼容窗口）', () => {
    it.each(['miniapp', 'mobile-app'] as const)(
      'v1 无 X-Sign-Mode 无 X-Sign-Key-Id：%s AT 通过（通道仍由 AT ct 决定）',
      async (clientType) => {
        const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

        await expect(
          guard.canActivate(
            createNativeContext({
              clientType,
              signKey: NATIVE_SIGN_KEY,
              ua: MINIAPP_SIGN_UA,
            }),
          ),
        ).resolves.toBe(true)

        expect(mocks.verifySignKey).toHaveBeenCalledTimes(1)
        expect(mocks.verifySignKey.mock.calls[0]?.[0]).toMatchObject({
          signKeyId: 'native-key-id',
          signature: expect.stringMatching(/^[0-9a-f]{64}$/),
        })
        expect(mocks.setNonceCache).toHaveBeenCalledWith(NATIVE_NONCE)
      },
    )

    it.each([
      { label: 'X-Sign-Mode=miniapp', signMode: 'miniapp' as const },
      { label: 'X-Sign-Mode=native', signMode: 'native' as const },
      { label: 'X-Sign-Mode 缺失（旧模式头可省）', signMode: null },
    ])('旧格式（裸 hex + X-Sign-Key-Id，$label）仍通过', async ({ signMode }) => {
      const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

      await expect(
        guard.canActivate(
          createNativeContext({
            signFormat: 'legacy',
            signMode,
            signKey: NATIVE_SIGN_KEY,
          }),
        ),
      ).resolves.toBe(true)

      expect(mocks.verifySignKey).toHaveBeenCalledWith({
        signKeyId: 'native-key-id',
        signature: expect.stringMatching(/^[0-9a-f]{64}$/),
        raw: expect.stringContaining('ua=walnut-miniapp'),
        userId: 'native-user',
        deviceId: NATIVE_DEVICE_ID,
        sessionId: 'native-sid',
      })
    })

    it('v1 信封 + 同时带一致的旧 X-Sign-Key-Id → 通过（双发窗口）', async () => {
      const { guard, mocks } = createGuard({ nativeSignKey: NATIVE_SIGN_KEY })

      await expect(
        guard.canActivate(
          createNativeContext({
            legacyKeyId: 'native-key-id',
            signKey: NATIVE_SIGN_KEY,
          }),
        ),
      ).resolves.toBe(true)
      expect(mocks.verifySignKey).toHaveBeenCalledTimes(1)
    })

    it('v1 信封 + 旧 X-Sign-Key-Id 不一致 → 40112（fail-closed，不调用 verify / 不消费 nonce）', async () => {
      const { guard, mocks } = createGuard({ nativeKeyValid: true })

      await expect(
        guard.canActivate(createNativeContext({ legacyKeyId: 'another-kid' })),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

      expect(mocks.verifySignKey).not.toHaveBeenCalled()
      expect(mocks.setNonceCache).not.toHaveBeenCalled()
    })

    it('非法 X-Sign-Mode 值 → 40112（即使 v1 信封本身有效）', async () => {
      const { guard, mocks } = createGuard({ nativeKeyValid: true })

      await expect(
        guard.canActivate(createNativeContext({ signMode: 'browser' })),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

      expect(mocks.verifySignKey).not.toHaveBeenCalled()
    })

    it.each([
      { label: '空串', sign: '' },
      { label: '过短裸 hex', sign: 'deadbeef' },
      { label: '带额外段的裸 hex', sign: `${'a'.repeat(64)}.kid-1` },
      { label: 'v1 缺 kid（v1..<hmac>）', sign: `v1..${'a'.repeat(64)}` },
      { label: 'v1 kid 含空格', sign: `v1.bad kid.${'a'.repeat(64)}` },
      { label: 'v1 kid 超长', sign: `v1.${'a'.repeat(65)}.${'a'.repeat(64)}` },
      { label: 'v1 kid 含点导致多段', sign: `v1.kid.1.${'a'.repeat(64)}` },
      { label: 'v1 缺 hmac 段', sign: 'v1.kid-1' },
      { label: 'v1 hmac 为空', sign: 'v1.kid-1.' },
      { label: 'v1 hmac 长度不足', sign: `v1.kid-1.${'a'.repeat(63)}` },
      { label: 'v1 hmac 非 hex', sign: `v1.kid-1.${'z'.repeat(64)}` },
      { label: 'v1 hmac 带额外段', sign: `v1.kid-1.${'a'.repeat(64)}.extra` },
      { label: '不支持的版本前缀 v2', sign: `v2.kid-1.${'a'.repeat(64)}` },
    ])('畸形 X-Sign（$label）→ 40112，不调用 verify / 不消费 nonce', async ({ sign }) => {
      const { guard, mocks } = createGuard({ nativeKeyValid: true })

      await expect(
        guard.canActivate(createNativeContext({ sign, signMode: null })),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)

      expect(mocks.verifySignKey).not.toHaveBeenCalled()
      expect(mocks.setNonceCache).not.toHaveBeenCalled()
    })

    it('旧格式裸 hex 非 hex 签名（带 X-Sign-Key-Id）→ 40112，不调用 verify', async () => {
      const { guard, mocks } = createGuard({ nativeKeyValid: true })

      await expect(
        guard.canActivate(createNativeContext({ signFormat: 'legacy', sign: 'z'.repeat(64) })),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidSignature)
      expect(mocks.verifySignKey).not.toHaveBeenCalled()
    })

    it('v1 信封但签名验不过（verify=false）→ 40112，40112/40113/nonce 语义不变', async () => {
      const { guard, mocks } = createGuard({ nativeKeyValid: false })

      await expect(guard.canActivate(createNativeContext())).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.verifySignKey).toHaveBeenCalledTimes(1)
      expect(mocks.setNonceCache).not.toHaveBeenCalled()
    })
  })
})
