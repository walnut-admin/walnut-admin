import type { ExecutionContext } from '@nestjs/common'
import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
  WalnutAdminExceptionSessionKeyInvalid,
} from '@walnut-server/exceptions/business/auth'
import {
  buildSignV3PreRaw,
  buildSignV3Raw,
  preAuthKeyFingerprint,
  preAuthKeyKidForSpki,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardSign } from '../sign.guard'

/**
 * SignGuard 编排单测（**请求签 v3-only**：v1 / v2 / SIGN_V3_MODE 已删除）：
 * - 策略门 / F-05 声明端透传；
 * - 版本门：`X-Sign-Version` 只接受 `3`，缺 / `2` / 未知 → 40112（不消费 nonce）；
 * - 已认证 → v3（`sk1-`）；未登录 → v3-pre（`pk1-`）；
 * - MFA-pending 唯一例外：AT 已发但 MFA 未完成 / 未登记 sk1（state none + fresh + cache 未命中）
 *   时，已认证请求可用 `pk1-` 走 v3-pre 收尾 MFA；任何不满足 / 失败 → 40126（fail-closed）；
 * - 40125（无 key）/ 40126（信封、签名、nonce 重放）/ 40127（revoked）/ 40113（越窗）语义；
 * - SEC-5：nonce 只在验签通过后写；ticket 进 canonical。
 */

const DEVICE_ID = 'g3-unit-device'
const AES_KEY = 'g3-unit-aes-key'
const NONCE = 'a1b2c3d4e5f60718a1b2c3d4e5f60718'
const UA = 'g3-unit-ua'
const NATIVE_DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
const DEFAULT_PATH = '/system/user/lock/read'
const SID = 'a'.repeat(32)
const USER_ID = 'u1'
const EPOCH_MS = 12 * 60 * 60 * 1000

interface TestKey {
  privateKey: KeyObject
  spki: string
  kid: string
  fp: string
}

function makeKey(kind: 'session' | 'preauth'): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return {
    privateKey,
    spki,
    fp: kind === 'session' ? sessionKeyFingerprint(spki) : preAuthKeyFingerprint(spki),
    kid: kind === 'session' ? sessionKeyKidForSpki(spki) : preAuthKeyKidForSpki(spki),
  }
}

function signRaw(key: TestKey, raw: string): string {
  return signBytes('sha256', Buffer.from(raw, 'utf8'), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
}

const SESSION_KEY = makeKey('session')
const PREAUTH_KEY = makeKey('preauth')
const NOW = () => Date.now()

function activeSession(now = NOW()) {
  return {
    createdAt: now,
    authSessionKeyHash: Buffer.alloc(32, 7),
    sessionKeys: {
      state: 'active',
      activeKid: SESSION_KEY.kid,
      registeredAt: now,
      keys: [
        {
          kid: SESSION_KEY.kid,
          alg: 'ES256' as const,
          spki: SESSION_KEY.spki,
          fp: SESSION_KEY.fp,
          state: 'active' as const,
          createdAt: now,
        },
      ],
    },
  }
}

function preAuthRecord() {
  return {
    state: 'active',
    activeKid: PREAUTH_KEY.kid,
    alg: 'ES256',
    spki: PREAUTH_KEY.spki,
    spkiSha256Hex: PREAUTH_KEY.fp,
  }
}

interface SignGuardMocks {
  getAesKeyCache: ReturnType<typeof vi.fn>
  setNonceCacheV3: ReturnType<typeof vi.fn>
  setNonceCacheV3Pre: ReturnType<typeof vi.fn>
  getPreAuthKeyCache: ReturnType<typeof vi.fn>
  getAuthSessionRecord: ReturnType<typeof vi.fn>
  getVerifiedCache: ReturnType<typeof vi.fn>
}

interface CreateGuardOptions {
  session?: unknown
  nonceV3Recorded?: boolean
  nonceV3PreRecorded?: boolean
  preauthRecord?: unknown
  /** 本会话 MFA verified cache：true = 已完成；false/null = 未完成；'throw' = 读失败。 */
  mfaVerifiedCache?: boolean | null | 'throw'
  /** 不注入 cacheMfaService（模拟 DI 缺失 → fail-closed）。 */
  skipMfaCache?: boolean
  authPolicyService?: { evaluateSign: ReturnType<typeof vi.fn> }
}

function createGuard(options: CreateGuardOptions = {}): {
  guard: WalnutAdminGuardSign
  mocks: SignGuardMocks
} {
  const mocks: SignGuardMocks = {
    getAesKeyCache: vi.fn(async () => AES_KEY),
    setNonceCacheV3: vi.fn(async () => options.nonceV3Recorded ?? true),
    setNonceCacheV3Pre: vi.fn(async () => options.nonceV3PreRecorded ?? true),
    getPreAuthKeyCache: vi.fn(async () =>
      options.preauthRecord === undefined ? preAuthRecord() : options.preauthRecord,
    ),
    getAuthSessionRecord: vi.fn(async () => options.session ?? null),
    getVerifiedCache: vi.fn(async () => {
      if (options.mfaVerifiedCache === 'throw') throw new Error('mfa cache down')
      return options.mfaVerifiedCache === true
    }),
  }

  const reflector = { getAllAndOverride: () => false }
  const configService = {
    get: (key: string) => {
      if (key === 'app.api.prefix') return 'w'
      if (key === 'app.api.version') return 1
      return undefined
    },
  }

  const guard = new WalnutAdminGuardSign(
    reflector as never,
    {
      getAesKeyCache: mocks.getAesKeyCache,
      setNonceCacheV3: mocks.setNonceCacheV3,
      setNonceCacheV3Pre: mocks.setNonceCacheV3Pre,
      getPreAuthKeyCache: mocks.getPreAuthKeyCache,
    } as never,
    {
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

interface SignContextOptions {
  user?: {
    userId: string
    sid: string
    mfaSetup?: boolean
    mfaVerified?: boolean
    ct?: string
  } | null
  nativeClientType?: 'miniapp' | 'mobile-app'
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path?: string
  body?: unknown
  rawBody?: Buffer
  timestamp?: number
  nonce?: string
  ticketId?: string
  versionHeader?: string | null
  extraHeaders?: Record<string, string>
  signOverride?: string
  omitSign?: boolean
  /** 用 pk1 信封 / v3-pre canonical（未登录 pre-auth 或 MFA-pending 已认证请求）。 */
  preauth?: boolean
  preauthKey?: TestKey
  sessionKey?: TestKey
  tamperSignature?: boolean
  omitCookie?: boolean
}

interface BuiltContext {
  context: ExecutionContext
  request: Record<string, unknown>
  timestamp: number
  nonce: string
  kid: string
  raw: string
  signature: string
}

function toContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function signGuardV3SpecHandler() {},
    getClass: () => class SignGuardV3SpecController {},
  } as unknown as ExecutionContext
}

function buildSignedContext(options: SignContextOptions = {}): BuiltContext {
  const native = options.nativeClientType
  const method = options.method ?? 'GET'
  const fullPath = options.path ?? DEFAULT_PATH
  const [pathOnly = '/', ...rest] = fullPath.split('?')
  const query = rest.length > 0 ? rest.join('?') : undefined
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? NONCE
  const rawBody =
    options.rawBody ??
    (options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8'))
  const hasBody = rawBody !== undefined && rawBody.length > 0
  const bodySha256Hex = createHash('sha256')
    .update(rawBody ?? Buffer.alloc(0))
    .digest('hex')
  const ua = native === undefined ? UA : MINIAPP_SIGN_UA
  const rawUser =
    native === undefined
      ? options.user === undefined
        ? null
        : options.user
      : options.user === undefined
        ? { userId: 'native-user', sid: SID }
        : options.user
  const user =
    rawUser === null
      ? null
      : {
          ...rawUser,
          ...(native === undefined ? {} : { ct: native }),
          ...(rawUser.sid === undefined ? {} : { sid: rawUser.sid.toLowerCase() }),
        }
  const usePreAuth = options.preauth === true || user === null
  const key = usePreAuth ? (options.preauthKey ?? PREAUTH_KEY) : (options.sessionKey ?? SESSION_KEY)
  const canonical = {
    method,
    path: pathOnly || '/',
    ...(query === undefined ? {} : { query }),
    ...(hasBody ? { contentType: 'application/json' } : {}),
    bodySha256Hex,
    timestamp,
    nonce,
    kid: key.kid,
    ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
    ua,
  }
  const raw = usePreAuth
    ? buildSignV3PreRaw({ ...canonical, deviceId: DEVICE_ID })
    : buildSignV3Raw({ ...canonical, sid: user.sid })
  const validSignature = signRaw(key, raw)
  const signature =
    options.tamperSignature === true ? signRaw(key, `${raw}tampered`) : validSignature
  const headers: Record<string, string> = {
    'x-nonce': nonce,
    'x-timestamp': String(timestamp),
    'user-agent': native === undefined ? UA : 'g3-native-network-ua',
    ...(hasBody ? { 'content-type': 'application/json' } : {}),
    ...(options.ticketId === undefined ? {} : { 'x-sign-ticket': options.ticketId }),
    ...(native === undefined ? {} : { 'x-device-id': NATIVE_DEVICE_ID }),
    ...(options.versionHeader === null ? {} : { 'x-sign-version': options.versionHeader ?? '3' }),
    ...(options.omitSign ? {} : { 'x-sign': options.signOverride ?? `v3.${key.kid}.${signature}` }),
    ...(options.extraHeaders ?? {}),
  }
  const signedCookies: Record<string, string> =
    native !== undefined || options.omitCookie === true
      ? {}
      : { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID }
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
  return {
    context: toContext(request),
    request,
    timestamp,
    nonce,
    kid: key.kid,
    raw,
    signature,
  }
}

function expectCode(error: unknown, code: number, reason?: string): void {
  const response = (error as { getResponse?: () => unknown }).getResponse?.() as
    | { errCode?: number; code?: number; meta?: { reason?: string } }
    | undefined
  expect(response?.errCode ?? response?.code).toBe(code)
  if (reason !== undefined) expect(response?.meta?.reason).toBe(reason)
}

async function expectSignError(
  promise: Promise<unknown>,
  code: number,
  reason?: string,
): Promise<void> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected a sign guard rejection').toBeInstanceOf(Error)
  expectCode(caught, code, reason)
}

describe('sign guard：F-05 pre-auth 声明端透传', () => {
  it('匿名 miniapp 声明原样传给 evaluateSign（不自行降为 admin-web 浏览器签名）', async () => {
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

describe('sign guard：v3-only 版本门（X-Sign-Version 只接受 3）', () => {
  it('缺 X-Sign-Version → 40112，不查 aesKey / 不消费 nonce', async () => {
    const { guard, mocks } = createGuard()
    const { context } = buildSignedContext({ versionHeader: null })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(mocks.getAesKeyCache).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV3Pre).not.toHaveBeenCalled()
  })

  it.each(['1', '2', '4', '02', '2.0', 'v2'])(
    '缺 / 旧 / 未知版本 %s → 40112，不消费 nonce',
    async (versionHeader) => {
      const { guard, mocks } = createGuard()
      const { context } = buildSignedContext({ versionHeader })

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionInvalidSignature,
      )
      expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
      expect(mocks.setNonceCacheV3Pre).not.toHaveBeenCalled()
    },
  )

  it('版本头 3 + 畸形 X-Sign → 40126 envelope_invalid（不是 40112 / 40129）', async () => {
    const { guard } = createGuard()
    const { context } = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      signOverride: `v2.e1.${'a'.repeat(64)}`,
    })
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSessionKeyInvalid,
    )
  })
})

describe('sign guard v3：已认证 sk1（v3）', () => {
  it('成功：POST + body + X-Sign-Ticket 进 canonical；挂 walnutSignV2（version 3 / session-key）', async () => {
    const now = Date.now()
    const { guard, mocks } = createGuard({ session: activeSession(now) })
    const { context, request, kid, nonce, timestamp } = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      method: 'POST',
      body: { a: 1, nested: { b: '中文' } },
      ticketId: 'st_unit_ticket',
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(mocks.getAuthSessionRecord).toHaveBeenCalledWith(USER_ID, DEVICE_ID, SID)
    expect(mocks.setNonceCacheV3).toHaveBeenCalledWith(kid, nonce)
    expect(mocks.setNonceCacheV3Pre).not.toHaveBeenCalled()
    expect(request.walnutSignV2).toMatchObject({
      version: 3,
      factor: 'session-key',
      requestKid: kid,
      sid: SID,
      ticketId: 'st_unit_ticket',
      nonce,
      epoch: Math.floor(timestamp / EPOCH_MS),
      kid: `e${Math.floor(timestamp / EPOCH_MS)}`,
    })
  })

  it('签名错 / 篡改 ticket → 40126 signature_invalid，且不写 nonce（SEC-5 先验后记）', async () => {
    const { guard, mocks } = createGuard({ session: activeSession() })
    const tampered = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      ticketId: 'st_unit_ticket',
      extraHeaders: { 'x-sign-ticket': 'st_other_ticket' },
    })
    await expectSignError(guard.canActivate(tampered.context), 40126, 'signature_invalid')
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()

    const bad = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      signOverride: `v3.${SESSION_KEY.kid}.${signRaw(SESSION_KEY, 'wrong-raw')}`,
    })
    await expect(guard.canActivate(bad.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionSessionKeyInvalid,
    )
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
  })

  it('nonce 重放（缓存已占用）→ 40126 nonce_replay；无效签名不消费 nonce', async () => {
    const { guard, mocks } = createGuard({
      session: activeSession(),
      nonceV3Recorded: false,
    })
    const { context } = buildSignedContext({ user: { userId: USER_ID, sid: SID } })
    await expectSignError(guard.canActivate(context), 40126, 'nonce_replay')
    expect(mocks.setNonceCacheV3).toHaveBeenCalledTimes(1)
  })

  it('时间窗：过去 120s / 未来 60s 内通过；越窗 → 40113 且不写 nonce', async () => {
    const now = Date.now()
    const okPast = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      timestamp: now - 119_000,
    })
    await expect(
      createGuard({ session: activeSession(now) }).guard.canActivate(okPast.context),
    ).resolves.toBe(true)

    const okFuture = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      timestamp: now + 59_000,
    })
    await expect(
      createGuard({ session: activeSession(now) }).guard.canActivate(okFuture.context),
    ).resolves.toBe(true)

    for (const timestamp of [now - 121_000, now + 61_000]) {
      const { guard, mocks } = createGuard({ session: activeSession(now) })
      const expired = buildSignedContext({ user: { userId: USER_ID, sid: SID }, timestamp })
      await expect(guard.canActivate(expired.context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionExpiredSignature,
      )
      expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    }
  })

  it('会话无 sk1 → 40125 no_session_key；revoked → 40127 key_state_revoked；未知 kid → 40126 unknown_kid', async () => {
    const none = createGuard({
      session: {
        createdAt: NOW(),
        authSessionKeyHash: Buffer.alloc(32, 7),
        sessionKeys: { state: 'none', keys: [] },
      },
    })
    const pendingSignedV3 = buildSignedContext({ user: { userId: USER_ID, sid: SID } })
    await expectSignError(none.guard.canActivate(pendingSignedV3.context), 40125, 'no_session_key')

    const revoked = createGuard({
      session: {
        createdAt: NOW(),
        authSessionKeyHash: Buffer.alloc(32, 7),
        sessionKeys: { state: 'revoked', revokedAt: NOW(), keys: [] },
      },
    })
    await expectSignError(
      revoked.guard.canActivate(
        buildSignedContext({ user: { userId: USER_ID, sid: SID } }).context,
      ),
      40127,
      'key_state_revoked',
    )

    const otherKey = makeKey('session')
    const unknownKid = createGuard({ session: activeSession() })
    await expectSignError(
      unknownKid.guard.canActivate(
        buildSignedContext({ user: { userId: USER_ID, sid: SID }, sessionKey: otherKey }).context,
      ),
      40126,
      'unknown_kid',
    )
  })

  it('时间戳格式错 / nonce 形态错 / 缺 cookie → 40126；不写 nonce', async () => {
    const cases: SignContextOptions[] = [{ user: { userId: USER_ID, sid: SID }, omitCookie: true }]
    for (const options of cases) {
      const { guard, mocks } = createGuard({ session: activeSession() })
      const { context } = buildSignedContext(options)
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        WalnutAdminExceptionSessionKeyInvalid,
      )
      expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    }

    // 非整数毫秒时间戳：先按合法时间签，再改 header（verifier 先解析时间戳 → 40126 timestamp_invalid）。
    const { guard, mocks } = createGuard({ session: activeSession() })
    const badTimestamp = buildSignedContext({ user: { userId: USER_ID, sid: SID } })
    ;(badTimestamp.request.headers as Record<string, string>)['x-timestamp'] = '1.5'
    await expectSignError(guard.canActivate(badTimestamp.context), 40126, 'timestamp_invalid')
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()

    // 非 32hex nonce：先按合法 nonce 签，再改 header（verifier 先校验 nonce 形态 → 40126 nonce_invalid）。
    const badNonce = buildSignedContext({ user: { userId: USER_ID, sid: SID } })
    ;(badNonce.request.headers as Record<string, string>)['x-nonce'] = 'NOT-A-NONCE'
    await expectSignError(guard.canActivate(badNonce.context), 40126, 'nonce_invalid')
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
  })
})

describe('sign guard v3-pre：未登录 admin / desktop（pk1）', () => {
  it('成功：v3-pre canonical（deviceId 代 sid）→ 挂 walnutSignV3Pre；不用 aesKey / 不写 v3 nonce', async () => {
    const { guard, mocks } = createGuard()
    const { context, request, kid, nonce } = buildSignedContext({ user: null })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(mocks.getAesKeyCache).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV3Pre).toHaveBeenCalledWith(kid, nonce)
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    expect(request.walnutSignV3Pre).toMatchObject({
      version: 3,
      scope: 'pre-auth',
      kid,
      alg: 'ES256',
      deviceId: DEVICE_ID,
      nonce,
    })
    expect(request.walnutSignV2).toBeUndefined()
  })

  it('缺 preauth key → 40125 preauth_key_required；签名错 → 40126 preauth_signature_invalid', async () => {
    const noKey = createGuard({ preauthRecord: null })
    await expectSignError(
      noKey.guard.canActivate(buildSignedContext({ user: null }).context),
      40125,
      'preauth_key_required',
    )

    const { guard } = createGuard()
    const bad = buildSignedContext({ user: null, tamperSignature: true })
    await expectSignError(guard.canActivate(bad.context), 40126, 'preauth_signature_invalid')
  })

  it('重放 / 过期：nonce 已占用 → 40126 preauth_nonce_replay；越窗 → 40113', async () => {
    const replay = createGuard({ nonceV3PreRecorded: false })
    await expectSignError(
      replay.guard.canActivate(buildSignedContext({ user: null }).context),
      40126,
      'preauth_nonce_replay',
    )

    const { guard, mocks } = createGuard()
    const expired = buildSignedContext({ user: null, timestamp: Date.now() - 120_001 })
    await expect(guard.canActivate(expired.context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionExpiredSignature,
    )
    expect(mocks.setNonceCacheV3Pre).not.toHaveBeenCalled()
  })
})

describe('sign guard：MFA-pending 受限 v3-pre（认证态、服务端状态驱动）', () => {
  function pendingSession() {
    return {
      createdAt: NOW(),
      authSessionKeyHash: Buffer.alloc(32, 7),
      sessionKeys: { state: 'none', keys: [] },
    }
  }

  it('pending 已认证请求用 pk1 / v3-pre → 通过；MFA 完成后（cache 命中）→ 该路径 40126', async () => {
    const pending = createGuard({ session: pendingSession(), mfaVerifiedCache: false })
    const { context, request } = buildSignedContext({
      user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
      preauth: true,
    })
    await expect(pending.guard.canActivate(context)).resolves.toBe(true)
    expect(request.walnutSignV3Pre).toMatchObject({
      scope: 'pre-auth',
      deviceId: DEVICE_ID,
      kid: PREAUTH_KEY.kid,
    })
    expect(request.walnutSignV2).toBeUndefined()
    expect(pending.mocks.setNonceCacheV3Pre).toHaveBeenCalledWith(PREAUTH_KEY.kid, NONCE)
    expect(pending.mocks.getAuthSessionRecord).toHaveBeenCalledWith(USER_ID, DEVICE_ID, SID)

    const verified = createGuard({ session: pendingSession(), mfaVerifiedCache: true })
    await expectSignError(
      verified.guard.canActivate(
        buildSignedContext({
          user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
          preauth: true,
        }).context,
      ),
      40126,
      'preauth_envelope_invalid',
    )
    expect(verified.mocks.setNonceCacheV3Pre).not.toHaveBeenCalled()
  })

  it('pending 但无 pk1（发 v3 sk1）→ 40125 no_session_key（不能登记 / 不能越权）', async () => {
    const { guard } = createGuard({ session: pendingSession(), mfaVerifiedCache: false })
    const { context } = buildSignedContext({
      user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
    })
    await expectSignError(guard.canActivate(context), 40125, 'no_session_key')
  })

  it('非 pending 的已认证请求不得用 pk1：active / revoked / 非 fresh / 缺 session / 未启用 MFA / 原生 → 40126', async () => {
    const now = NOW()
    const cases: Array<{
      name: string
      options: CreateGuardOptions
      contextOptions?: SignContextOptions
    }> = [
      { name: 'active', options: { session: activeSession(now), mfaVerifiedCache: false } },
      {
        name: 'revoked',
        options: {
          session: { createdAt: now, sessionKeys: { state: 'revoked', keys: [] } },
          mfaVerifiedCache: false,
        },
      },
      {
        name: 'expired',
        options: {
          session: { createdAt: now - 300_001, sessionKeys: { state: 'none', keys: [] } },
          mfaVerifiedCache: false,
        },
      },
      { name: 'missing session', options: { session: null, mfaVerifiedCache: false } },
      {
        name: 'mfa not enabled',
        options: { session: pendingSession(), mfaVerifiedCache: false },
        contextOptions: {
          user: { userId: USER_ID, sid: SID, mfaSetup: false, mfaVerified: false },
        },
      },
      {
        name: 'native carrier',
        options: { session: pendingSession(), mfaVerifiedCache: false },
        contextOptions: {
          user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
          nativeClientType: 'miniapp',
        },
      },
    ]
    for (const item of cases) {
      const { guard, mocks } = createGuard(item.options)
      const { context } = buildSignedContext({
        user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
        preauth: true,
        ...(item.contextOptions ?? {}),
      })
      await expectSignError(guard.canActivate(context), 40126, 'preauth_envelope_invalid')
      expect(mocks.setNonceCacheV3Pre, item.name).not.toHaveBeenCalled()
    }
  })

  it('cache 读失败 / 未注入 cache → fail-closed（40126）', async () => {
    const throwing = createGuard({ session: pendingSession(), mfaVerifiedCache: 'throw' })
    await expectSignError(
      throwing.guard.canActivate(
        buildSignedContext({
          user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
          preauth: true,
        }).context,
      ),
      40126,
      'preauth_envelope_invalid',
    )

    const missing = createGuard({ session: pendingSession(), skipMfaCache: true })
    await expectSignError(
      missing.guard.canActivate(
        buildSignedContext({
          user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
          preauth: true,
        }).context,
      ),
      40126,
      'preauth_envelope_invalid',
    )
  })

  it('pending 但无 preauth key → 40125 preauth_key_required（状态判定放行后由 preauth verifier 校验）', async () => {
    const { guard } = createGuard({
      session: pendingSession(),
      mfaVerifiedCache: false,
      preauthRecord: null,
    })
    await expectSignError(
      guard.canActivate(
        buildSignedContext({
          user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
          preauth: true,
        }).context,
      ),
      40125,
      'preauth_key_required',
    )
  })
})

/**
 * 回归：SignFree 端点（`/auth/mfa/*`、`/system/user/mfa/totp/*` 类级 SignFree）不强制签名；
 * 但 admin / desktop 的 v3 客户端仍会给已认证请求带 `sk1-` 签名。响应签共享白名单包含
 * `/system/user/mfa/*`，kResp 上下文（`walnutSignV2`）只在 v3 验签成功时挂 → 之前 SignFree
 * 直接跳过 → 响应不签 → 客户端 40099（J10 TOTP 绑定弹窗打不开 / J2 /mfa-verified 不跳转）。
 * 修复：SignFree 上的已认证 sk1 请求 best-effort 验签并挂响应签上下文，失败**不拒绝**。
 */
describe('sign guard：SignFree 端点的已签名请求（顺带挂响应签上下文）', () => {
  const requireSignFalse = vi.fn(async () => ({
    requireSign: false,
    mode: 'anonymous' as const,
    source: 'endpoint-free' as const,
    reason: 'endpoint_free' as const,
  }))

  it('已认证 + sk1 v3 签名：放行并挂 walnutSignV2（响应签可签 kResp）；nonce 验签后才写', async () => {
    const now = Date.now()
    const { guard, mocks } = createGuard({
      session: activeSession(now),
      authPolicyService: { evaluateSign: requireSignFalse },
    })
    const { context, request, kid, nonce, timestamp } = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      method: 'POST',
      path: '/system/user/mfa/totp/generate',
      body: { reauthToken: 'rt_unit' },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)

    expect(mocks.getAuthSessionRecord).toHaveBeenCalledWith(USER_ID, DEVICE_ID, SID)
    expect(mocks.setNonceCacheV3).toHaveBeenCalledWith(kid, nonce)
    expect(request.walnutSignV2).toMatchObject({
      version: 3,
      factor: 'session-key',
      requestKid: kid,
      sid: SID,
      nonce,
      aesKey: AES_KEY,
      epoch: Math.floor(timestamp / EPOCH_MS),
      kid: `e${Math.floor(timestamp / EPOCH_MS)}`,
    })
  })

  it('未带签名（native / 无 X-Sign）：照常放行，不查会话、不写 nonce、不挂上下文', async () => {
    const { guard, mocks } = createGuard({
      session: activeSession(),
      authPolicyService: { evaluateSign: requireSignFalse },
    })
    const { context, request } = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      method: 'POST',
      path: '/system/user/mfa/totp/generate',
      omitSign: true,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(mocks.getAuthSessionRecord).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    expect(request.walnutSignV2).toBeUndefined()
  })

  it('签名无效：不拒绝（SignFree 语义不变），但不挂上下文、不写 nonce', async () => {
    const { guard, mocks } = createGuard({
      session: activeSession(),
      authPolicyService: { evaluateSign: requireSignFalse },
    })
    const tampered = buildSignedContext({
      user: { userId: USER_ID, sid: SID },
      method: 'POST',
      path: '/system/user/mfa/totp/generate',
      body: { reauthToken: 'rt_unit' },
      tamperSignature: true,
    })

    await expect(guard.canActivate(tampered.context)).resolves.toBe(true)
    expect(tampered.request.walnutSignV2).toBeUndefined()
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
  })

  it('已认证 MFA-pending 的 pk1 v3-pre 签名：不误当 sk1 验签，放行但无响应签上下文', async () => {
    const { guard, mocks } = createGuard({
      session: activeSession(),
      authPolicyService: { evaluateSign: requireSignFalse },
    })
    const { context, request } = buildSignedContext({
      user: { userId: USER_ID, sid: SID, mfaSetup: true, mfaVerified: false },
      preauth: true,
      method: 'POST',
      path: '/system/user/mfa/totp/verify',
      body: { code: '123456' },
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(request.walnutSignV2).toBeUndefined()
    expect(mocks.setNonceCacheV3).not.toHaveBeenCalled()
    expect(mocks.setNonceCacheV3Pre).not.toHaveBeenCalled()
  })
})
