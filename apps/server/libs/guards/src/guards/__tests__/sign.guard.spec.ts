import type { ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyInvalid,
  WalnutAdminExceptionSessionKeyRequired,
  WalnutAdminExceptionSignVersionUnsupported,
} from '@walnut-server/exceptions/business/auth'
import { buildSignV2Raw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSign } from '../sign.guard'

/**
 * SignGuard 编排单测（v2 唯一回退版 + v3）：策略门、版本分派、v2 全链路（canonical / kid /
 * 时间窗 / 双单因子 / rawBody / X-Sign-Ticket / SEC-5 nonce 后置 / 并发）、v3 off→40129 与
 * required 防降级（V3R-01）。
 * v1 裸 64hex、`SIGN_V2_MODE` dual/observe/off 双读、旧 `SIGN_TICKET` cookie 与旧 native
 * signKey 通道均已删除：缺版本 / 未知版本一律 40112，不再有任何 v1 回退用例。
 */

const DEVICE_ID = 'g3-unit-device'
const AES_KEY = 'g3-unit-aes-key'
const NONCE = 'a1b2c3d4e5f60718a1b2c3d4e5f60718'
const NATIVE_DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
const V2_UA = 'g3-unit-ua'
const V2_DEFAULT_PATH = '/system/user/lock/read'
const V2_SESSION_HASH = Buffer.alloc(32, 9)
const EPOCH_MS = 12 * 60 * 60 * 1000

interface SignGuardMocks {
  getAesKeyCache: ReturnType<typeof vi.fn>
  setNonceCacheV2: ReturnType<typeof vi.fn>
  setNonceCacheV3: ReturnType<typeof vi.fn>
  setNonceCacheV3Pre: ReturnType<typeof vi.fn>
  getPreAuthKeyCache: ReturnType<typeof vi.fn>
  getAuthSessionKeyHash: ReturnType<typeof vi.fn>
  getAuthSessionRecord: ReturnType<typeof vi.fn>
  getVerifiedCache: ReturnType<typeof vi.fn>
}

interface CreateGuardOptions {
  aesKey?: string | null
  /** v2 nonce 是否记录成功（默认 true；false = 重放 / 已占用） */
  nonceV2Recorded?: boolean
  /** F-05：注入策略服务，断言 guard 原样透传声明（不自行解释端） */
  authPolicyService?: { evaluateSign: ReturnType<typeof vi.fn> }
  /** app.signV3（缺省 = off：拒 v3 → 40129；`null` 与 undefined 同）。 */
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
    getAesKeyCache: vi.fn(async () => (options.aesKey === undefined ? AES_KEY : options.aesKey)),
    setNonceCacheV2: vi.fn(async () => options.nonceV2Recorded ?? true),
    setNonceCacheV3: vi.fn(async () => true),
    setNonceCacheV3Pre: vi.fn(async () => true),
    getPreAuthKeyCache: vi.fn(async () => null),
    getAuthSessionKeyHash: vi.fn(async () => V2_SESSION_HASH),
    getAuthSessionRecord: vi.fn(async () =>
      options.session === undefined ? null : options.session,
    ),
    getVerifiedCache: vi.fn(async () => {
      if (options.mfaVerifiedCache === 'throw') throw new Error('mfa cache down')
      return options.mfaVerifiedCache === true
    }),
  }

  const reflector = { getAllAndOverride: () => false }
  const cacheRsaService = { getRsaPubKeyCache: vi.fn(async () => 'rsa-pub-key') }
  const configService = {
    // 与 app.config.ts 同口径：version 是数字（stripApiPrefix 自己拼 `v${version}`）
    get: (key: string) => {
      if (key === 'app.api.prefix') return 'w'
      if (key === 'app.api.version') return 1
      if (key === 'app.signV3') {
        return options.signV3 === null ? undefined : options.signV3
      }
      return undefined
    },
  }

  const guard = new WalnutAdminGuardSign(
    reflector as never,
    {
      getAesKeyCache: mocks.getAesKeyCache,
      setNonceCacheV2: mocks.setNonceCacheV2,
      setNonceCacheV3: mocks.setNonceCacheV3,
      setNonceCacheV3Pre: mocks.setNonceCacheV3Pre,
      getPreAuthKeyCache: mocks.getPreAuthKeyCache,
    } as never,
    cacheRsaService as never,
    {
      getAuthSessionKeyHash: mocks.getAuthSessionKeyHash,
      getAuthSessionRecord: mocks.getAuthSessionRecord,
    } as never,
    configService as never,
    options.authPolicyService as never,
    undefined,
    options.skipMfaCache === true
      ? undefined
      : ({ getVerifiedCache: mocks.getVerifiedCache } as never),
  )

  return { guard, mocks }
}

/** 仅给「策略跳过」用例：不进入签名校验，不需要任何签名头。 */
function createPolicyContext(): ExecutionContext {
  const request = {
    method: 'GET',
    url: '/w/v1/system/user/lock/read',
    body: {},
    headers: {},
    signedCookies: {},
    user: null,
  }
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function signGuardPolicySpecHandler() {},
    getClass: () => class SignGuardPolicySpecController {},
  } as unknown as ExecutionContext
}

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
    : { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID }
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
    const context = createPolicyContext()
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

describe('sign guard：版本分派（仅 v2 / v3，缺版本与未知版本都拒）', () => {
  it('缺 X-Sign-Version → 40112（v1 缺省回退已删除），不查 aesKey / 不消费 v2 nonce', async () => {
    const { guard, mocks } = createGuard()
    const { context } = buildV2Context({
      user: { userId: 'u', sid: 's' },
      versionHeader: null,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.getAesKeyCache).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
  })

  it.each(['1', '4', '02', '2.0', 'v2'])(
    '未知 / 已退役版本 %s → 40112，不消费 nonce',
    async (versionHeader) => {
      const { guard, mocks } = createGuard()
      const { context } = buildV2Context({ user: { userId: 'u', sid: 's' }, versionHeader })

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
      expect(mocks.getAesKeyCache).not.toHaveBeenCalled()
    },
  )

  it('版本头 2 与信封形态不一致（裸 hex / v1 信封 / 缺签名）→ 40112，不消费 nonce', async () => {
    const cases: V2ContextOptions[] = [
      { signOverride: 'a'.repeat(64) },
      { signOverride: `v1.e1.${'a'.repeat(64)}` },
      { omitSign: true },
    ]
    for (const options of cases) {
      const { guard, mocks } = createGuard()
      const { context } = buildV2Context({ user: { userId: 'u', sid: 's' }, ...options })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
    }
  })

  it.each([undefined, { mode: 'observe' }, { mode: 'prefer' }] as const)(
    'v2 是唯一回退版本：SIGN_V3_MODE=%s 下合法 v2 照常通过',
    async (signV3) => {
      const { guard, mocks } = createGuard(signV3 === undefined ? {} : { signV3 })
      const { context } = buildV2Context({ user: { userId: 'u', sid: 's' } })

      await expect(guard.canActivate(context)).resolves.toBe(true)
      expect(mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)
    },
  )

  it('v3 版本分派：SIGN_V3_MODE 缺省（off）→ 40129 v3_disabled（不是 40112；不消费 nonce）', async () => {
    const { guard, mocks } = createGuard()
    const { context } = buildV2Context({
      user: { userId: 'u', sid: 'a'.repeat(32) },
      versionHeader: '3',
      signOverride: `v3.sk1-AAAAAAAAAAAAAAAA.${'A'.repeat(86)}`,
    })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSignVersionUnsupported,
    )
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
  })

  it('v3 开启（observe）→ 真进入 v3 verifier：畸形信封 → 40126（不是 40129 / 40112）', async () => {
    const { guard } = createGuard({ signV3: { mode: 'observe' } })
    const { context } = buildV2Context({
      user: { userId: 'u', sid: 'a'.repeat(32) },
      versionHeader: '3',
      signOverride: 'v3.bad',
    })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSessionKeyInvalid,
    )
  })
})

describe('sign guard v2：双单因子 / native / 时间窗 / kid / rawBody / ticket / SEC-5', () => {
  it('v2 双因子：X-Sign-Version: 2 + v2.<kid>.<hmac>，rawBody hash canonical → 通过并挂 walnutSignV2', async () => {
    const { guard, mocks } = createGuard()
    const { context, request, kid, nonce } = buildV2Context({
      user: { userId: 'v2-user', sid: 'v2-sid' },
      method: 'POST',
      body: { a: 1, nested: { b: '中文' } },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(mocks.getAuthSessionKeyHash).toHaveBeenCalledWith('v2-user', DEVICE_ID, 'v2-sid')
    expect(mocks.setNonceCacheV2).toHaveBeenCalledWith(kid, nonce)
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

  it('v2 单因子匿名：无 req.user → anon:req 域 → 通过，factor=single-factor', async () => {
    const { guard, mocks } = createGuard()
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
    '%s v2：AT 绑定 x-device-id + 固定 MINIAPP_SIGN_UA，无 cookie → 通过',
    async (nativeClientType) => {
      const { guard, mocks } = createGuard()
      const { context, request } = buildV2Context({
        nativeClientType,
        user: { userId: 'native-user', sid: 'native-sid' },
        body: { a: 1 },
        method: 'POST',
      })

      await expect(guard.canActivate(context)).resolves.toBe(true)
      expect(request.walnutSignV2).toMatchObject({ factor: 'dual-factor', kid: expect.any(String) })
      expect(mocks.getAuthSessionKeyHash).toHaveBeenCalledWith(
        'native-user',
        NATIVE_DEVICE_ID,
        'native-sid',
      )
    },
  )

  it('native 缺 x-device-id header → 40112（不回退 cookie 设备）', async () => {
    const { guard } = createGuard()
    const { context, request } = buildV2Context({
      nativeClientType: 'miniapp',
      user: { userId: 'native-user', sid: 'native-sid' },
    })
    delete (request.headers as Record<string, string>)['x-device-id']

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('native header 与 AT 绑定设备不一致（auth.subject.deviceId 不同）→ 40112', async () => {
    const { guard } = createGuard()
    const { context, request } = buildV2Context({
      nativeClientType: 'miniapp',
      user: { userId: 'native-user', sid: 'native-sid' },
    })
    ;(request.auth as { subject: { deviceId: string } }).subject.deviceId =
      'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('v2 时间窗：past 120s / future 60s 内通过；越窗 → 40113（仅时间窗，不消费 nonce）', async () => {
    const now = Date.now()
    const okPast = buildV2Context({ timestamp: now - 119_000 })
    await expect(createGuard().guard.canActivate(okPast.context)).resolves.toBe(true)
    const okFuture = buildV2Context({ timestamp: now + 59_000 })
    await expect(createGuard().guard.canActivate(okFuture.context)).resolves.toBe(true)

    const tooOld = buildV2Context({ timestamp: now - 121_000 })
    const oldGuard = createGuard()
    await expect(oldGuard.guard.canActivate(tooOld.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionExpiredSignature,
    )
    expect(oldGuard.mocks.setNonceCacheV2).not.toHaveBeenCalled()

    const tooFuture = buildV2Context({ timestamp: now + 61_000 })
    const futureGuard = createGuard()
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
        const { guard, mocks } = createGuard()
        const { context } = buildV2Context({ timestamp })
        await expect(guard.canActivate(context)).resolves.toBe(true)
        expect(mocks.setNonceCacheV2).toHaveBeenCalledTimes(1)
      }
      for (const timestamp of [fixedNow - 120_001, fixedNow + 60_001]) {
        const { guard, mocks } = createGuard()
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
    const { guard } = createGuard()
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
      const { guard, mocks } = createGuard()
      const { context } = buildV2Context({ timestamp: now, kidOverride })
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV2).not.toHaveBeenCalled()
    }
  })

  it('v2 epoch 白名单边界：当前-1 的 kid 用其 epoch key 签当前时间戳仍可；current-2 / current+1 拒', async () => {
    const current = Math.floor(Date.now() / EPOCH_MS)
    const prev = createGuard()
    const prevCtx = buildV2Context({ kidOverride: `e${current - 1}` })
    await expect(prev.guard.canActivate(prevCtx.context)).resolves.toBe(true)
    expect(prevCtx.request.walnutSignV2).toMatchObject({
      kid: `e${current - 1}`,
      epoch: current - 1,
    })

    for (const kidOverride of [`e${current - 2}`, `e${current + 1}`]) {
      const { guard, mocks } = createGuard()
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
      const crossing = createGuard()
      const crossingCtx = buildV2Context({ timestamp: nearBoundary + 30_000 })
      await expect(crossing.guard.canActivate(crossingCtx.context)).resolves.toBe(true)
      expect(crossingCtx.request.walnutSignV2).toMatchObject({ epoch: nextEpoch })

      // 同一时刻、时间戳还在当前 epoch，却自选下一 epoch kid → 不在白名单 → 40112。
      const premature = createGuard()
      const prematureCtx = buildV2Context({ kidOverride: `e${nextEpoch}` })
      await expect(premature.guard.canActivate(prematureCtx.context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(premature.mocks.setNonceCacheV2).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rawBody 是 hash 的唯一来源：篡改 rawBody（不改 body 对象）→ 40112；缺失 / 非 JSON → 40112', async () => {
    // 正对照：body {a:1} + rawBody '{"a":1}'
    const ok = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
    })
    await expect(createGuard().guard.canActivate(ok.context)).resolves.toBe(true)

    // 同一 body 对象、rawBody 换成带空格 / 不同字节：hash 不同 → 40112（不重新 JSON.stringify）。
    const tampered = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
    })
    ;(tampered.request as { rawBody?: Buffer }).rawBody = Buffer.from('{ "a": 1 }', 'utf8')
    await expect(createGuard().guard.canActivate(tampered.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )

    // 声明了 body（content-length > 0）但拿不到 rawBody → 40112（不猜 / 不 stringify）。
    const missingRaw = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      extraHeaders: { 'content-length': '7', 'content-type': 'application/json' },
    })
    await expect(createGuard().guard.canActivate(missingRaw.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )

    // 非 application/json content-type + 非空 body → 40112（v2 只签 JSON / 空 body）。
    const textBody = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      rawBody: Buffer.from('hello', 'utf8'),
    })
    ;(textBody.request.headers as Record<string, string>)['content-type'] = 'text/plain'
    await expect(createGuard().guard.canActivate(textBody.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('v2 X-Sign-Ticket 原值进入 canonical 的 ticketId 并挂到上下文；改票 → 40112（一次性票头保留）', async () => {
    const signed = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
      ticketId: 'st_unit_ticket_1',
    })
    await expect(createGuard().guard.canActivate(signed.context)).resolves.toBe(true)
    expect(signed.request.walnutSignV2).toMatchObject({ ticketId: 'st_unit_ticket_1' })

    const swapped = buildV2Context({
      user: { userId: 'u', sid: 's' },
      method: 'POST',
      body: { a: 1 },
      ticketId: 'st_unit_ticket_1',
    })
    ;(swapped.request.headers as Record<string, string>)['x-sign-ticket'] = 'st_other_ticket'
    await expect(createGuard().guard.canActivate(swapped.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('v2 nonce 重放（缓存已占用，签名本身有效）→ 40112；判重延后到验签通过之后（SEC-5）', async () => {
    const { guard, mocks } = createGuard({ nonceV2Recorded: false })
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
    // 失败不挂已验签上下文（响应签名 / 审计不会把它当成功请求）。
    expect(request.walnutSignV2).toBeUndefined()
  })

  it('v2 已登录但会话不存在（sessionKeyHash=null）→ 40112，不回落单因子', async () => {
    const { guard, mocks } = createGuard({ nonceV2Recorded: true })
    mocks.getAuthSessionKeyHash.mockResolvedValueOnce(null)
    const { context } = buildV2Context({ user: { userId: 'u', sid: 's' } })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
  })

  it('v2 携带已退役旧头 X-Sign-Key-Id / X-Sign-Mode：旧头已删除、不参与 canonical → 合法 v2 仍通过', async () => {
    for (const extraHeaders of [{ 'x-sign-key-id': 'kid' }, { 'x-sign-mode': 'native' }] as Array<
      Record<string, string>
    >) {
      const { guard } = createGuard()
      const { context } = buildV2Context({ user: { userId: 'u', sid: 's' }, extraHeaders })
      await expect(guard.canActivate(context)).resolves.toBe(true)
    }
  })

  it('sec-5 v2：无效签名 → 40112，不写 nonce；同 nonce 的有效签名随后仍可通过', async () => {
    const { guard, mocks } = createGuard()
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
    const { guard, mocks } = createGuard()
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

describe('sign guard：SIGN_V3_MODE=required 防降级（V3R-01 服务端状态口径）', () => {
  it('仅 fresh pending 放行；post-MFA untrusted / active key / 超 5min / 缺 session / 缓存不可用 → 40125', async () => {
    const required = { signV3: { mode: 'required' } }
    const now = Date.now()
    const freshNone = { createdAt: now - 30_000, sessionKeys: { state: 'none' } }
    const userPending = { userId: 'u', sid: 's', mfaVerified: false, mfaSetup: true }

    // 1) V3R-01 核心：MFA 已完成（verified cache 命中）但 AT mfaVerified=false（设备不信任）→ 40125
    const postMfa = buildV2Context({ user: userPending })
    const postMfaGuard = createGuard({
      ...required,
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
        session: { createdAt: now, sessionKeys: { state: 'active' } },
        mfaVerifiedCache: false,
      }).guard.canActivate(activeKey.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 3) pending 超过 5min → 40125（refresh 不续期 createdAt）
    const stale = buildV2Context({ user: userPending })
    await expect(
      createGuard({
        ...required,
        session: { createdAt: now - 6 * 60_000, sessionKeys: { state: 'none' } },
        mfaVerifiedCache: false,
      }).guard.canActivate(stale.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 4) 缺 session → 40125
    await expect(
      createGuard({
        ...required,
        session: null,
        mfaVerifiedCache: false,
      }).guard.canActivate(stale.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 5) MFA 已启用但 verified cache 不可用 / 读失败 / 未注入 → fail-closed 40125
    const pending = buildV2Context({ user: userPending })
    await expect(
      createGuard({
        ...required,
        session: freshNone,
        skipMfaCache: true,
      }).guard.canActivate(pending.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)
    await expect(
      createGuard({
        ...required,
        session: freshNone,
        mfaVerifiedCache: 'throw',
      }).guard.canActivate(pending.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 6) 唯一宽限：fresh pending（state none + 5min 内 + 本会话 MFA 未完成）→ v2 放行
    const pendingGuard = createGuard({
      ...required,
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
        session: freshNone,
        mfaVerifiedCache: true,
      }).guard.canActivate(trusted.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)

    // 9) pre-auth B2：required 下匿名 v2 → 40125 preauth_key_required（不走 session / MFA 判定）
    const anon = buildV2Context({ user: null })
    await expect(
      createGuard({ ...required }).guard.canActivate(anon.context),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSessionKeyRequired)
  })
})
