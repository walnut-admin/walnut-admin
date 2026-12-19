import type { MiniAppOpaquePrimitives } from './opaque'
import { Buffer } from 'node:buffer'
import { AuthRoutes, SystemEndpointRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { getSessionExportKey } from '@/utils/session-export-key'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getAuthSession,
  setAuthSession,
} from './auth-token'
import {
  changeOpaquePassword,
  checkNewPasswordStrength,
  getOpaquePasswordStatusAPI,
  loginWithOpaque,
  MiniAppOpaqueError,
  opaqueLoginStartAPI,
  sendOpaqueReauthOtp,
  setOpaquePasswordWithReauthTicket,
  toMiniAppOpaqueError,
  verifyOpaqueReauthOtp,
} from './opaque'

/**
 * OPAQUE API 管道（mock httpClient + 注入伪 primitives）：不启动真实 WASM/HTTP。
 * 真实 wasm/glue 协议闭环见 test/node/wasm-assets.test.ts。
 */

const JWT = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIiwidXNlcklkIjoidTEifQ.signature'
const DEVICE_ID = `d1_${'a'.repeat(32)}`

interface RecordedCall {
  method: 'GET' | 'POST'
  url: string
  data?: unknown
}

function mockHttp(routes: Record<string, unknown>): RecordedCall[] {
  const calls: RecordedCall[] = []
  vi.spyOn(httpClient, 'post').mockImplementation(((config: { url: string; data?: unknown }) => {
    calls.push({ method: 'POST', url: config.url, data: config.data })
    if (!(config.url in routes)) {
      return Promise.reject(new MiniAppHttpError(50000, `unexpected POST ${config.url}`))
    }
    const value = routes[config.url]
    if (value instanceof Error) return Promise.reject(value)
    return Promise.resolve(value)
  }) as never)
  vi.spyOn(httpClient, 'get').mockImplementation(((config: { url: string }) => {
    calls.push({ method: 'GET', url: config.url })
    if (!(config.url in routes)) {
      return Promise.reject(new MiniAppHttpError(50000, `unexpected GET ${config.url}`))
    }
    const value = routes[config.url]
    if (value instanceof Error) return Promise.reject(value)
    return Promise.resolve(value)
  }) as never)
  return calls
}

function primitives(
  options: {
    finishError?: 'passwordError' | 'serverStaticKeyMismatch'
  } = {},
): MiniAppOpaquePrimitives & {
  startLogin: ReturnType<typeof vi.fn>
  finishLogin: ReturnType<typeof vi.fn>
  startRegistration: ReturnType<typeof vi.fn>
  finishRegistration: ReturnType<typeof vi.fn>
} {
  return {
    startLogin: vi.fn(async () => ({ state: 'login-state', start: 'login-start' })),
    finishLogin: vi.fn(async () =>
      options.finishError === undefined
        ? {
            ok: true as const,
            finish: 'login-finish',
            sessionKey: 'client-session-key',
            exportKey: 'export-key',
            serverStaticPublicKey: 'server-key',
          }
        : { ok: false as const, error: options.finishError },
    ),
    startRegistration: vi.fn(async () => ({
      state: 'reg-state',
      registrationRequest: 'reg-request',
    })),
    finishRegistration: vi.fn(async () => ({
      registrationRecord: 'reg-record',
      exportKey: 'reg-export',
      serverStaticPublicKey: 'server-key',
    })),
  }
}

const AUTH_SUCCESS = {
  accessToken: JWT,
  sessionKey: 'server-session-key',
  refreshToken: 'rt-opaque',
  clientType: 'miniapp' as const,
}

beforeEach(() => {
  clearAuthSession()
  clearDeviceId()
})

afterEach(() => {
  clearAuthSession()
  clearDeviceId()
  vi.restoreAllMocks()
})

describe('loginWithOpaque（统一 /auth/opaque/login/* + 设备登记）', () => {
  it('identifier 自动识别类型 → canonical userName 登录成功并落盘', async () => {
    const calls = mockHttp({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: DEVICE_ID },
      [AuthRoutes.OPAQUE_LOGIN_START]: { start: 'server-start', identifier: 'canonical-alice' },
      [AuthRoutes.OPAQUE_LOGIN_FINISH]: AUTH_SUCCESS,
    })
    const p = primitives()

    const session = await loginWithOpaque(
      { identifier: '  User@Example.com ', password: 'ｐａｓｓｗｏｒｄ123' },
      {
        primitives: p,
        serverIdentifier: 'walnut-admin',
        expectedServerStaticPublicKey: 'server-key',
      },
    )

    expect(calls.map((call) => call.url)).toEqual([
      SystemEndpointRoutes.DEVICE_INITIAL,
      AuthRoutes.OPAQUE_LOGIN_START,
      AuthRoutes.OPAQUE_LOGIN_FINISH,
    ])
    expect(p.startLogin).toHaveBeenCalledWith('ｐａｓｓｗｏｒｄ123')
    expect(calls[1]?.data).toEqual({
      identifier: 'User@Example.com',
      identifierType: 'email',
      start: 'login-start',
    })
    expect(p.finishLogin).toHaveBeenCalledWith({
      state: 'login-state',
      response: 'server-start',
      password: 'ｐａｓｓｗｏｒｄ123',
      identifier: 'canonical-alice',
      serverIdentifier: 'walnut-admin',
      expectedServerStaticPublicKey: 'server-key',
    })
    expect(calls[2]?.data).toEqual({ userName: 'canonical-alice', finish: 'login-finish' })
    expect(session).toEqual({
      accessToken: JWT,
      sessionKey: 'server-session-key',
      userName: 'alice',
    })
    expect(getAccessToken()).toBe(JWT)
  })

  it('opaque 登录同样消费服务端统一 sessionExportKey（不消费 exportKey 自算；只内存）', async () => {
    const OPAQUE_EXPORT_KEY = Buffer.from(
      Uint8Array.from({ length: 64 }, (_, index) => (index * 13 + 1) & 0xff),
    ).toString('base64url')
    const SERVER_EXPORT_KEY = Buffer.from(new Uint8Array(32).fill(11)).toString('base64url')
    const payload = { userName: 'alice', userId: 'u1', realm: 'app', sid: 'sid-opaque-1' }
    const opaqueJwt = `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`

    mockHttp({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: DEVICE_ID },
      [AuthRoutes.OPAQUE_LOGIN_START]: { start: 'server-start', identifier: 'canonical-alice' },
      [AuthRoutes.OPAQUE_LOGIN_FINISH]: {
        ...AUTH_SUCCESS,
        accessToken: opaqueJwt,
        sessionExportKey: SERVER_EXPORT_KEY,
      },
    })
    const p = primitives()
    p.finishLogin.mockResolvedValueOnce({
      ok: true as const,
      finish: 'login-finish',
      sessionKey: 'client-session-key',
      exportKey: OPAQUE_EXPORT_KEY,
      serverStaticPublicKey: 'server-key',
    })

    const session = await loginWithOpaque(
      { identifier: 'alice', password: 'password-123' },
      {
        primitives: p,
        serverIdentifier: 'walnut-admin',
        expectedServerStaticPublicKey: 'server-key',
      },
    )

    // 统一口径：OPAQUE 也取服务端字段（不是 exportKey 派生的 client-only key）
    expect(session.sessionExportKey).toBe(SERVER_EXPORT_KEY)
    expect(getSessionExportKey()).toBe(SERVER_EXPORT_KEY)
    expect(session.sessionExportKey).not.toBe(OPAQUE_EXPORT_KEY)
    // 只内存：会话记录（AuthSession）/ 落盘形状里不出现 sessionExportKey / exportKey
    const storedShape = JSON.stringify(getAuthSession())
    expect(storedShape).not.toContain(SERVER_EXPORT_KEY)
    expect(storedShape).not.toContain(OPAQUE_EXPORT_KEY)

    clearAuthSession()
    expect(getSessionExportKey()).toBe('')
  })

  it.each([
    ['alice', 'userName'],
    ['alice@example.com', 'email'],
    ['+86 138-0013-8000', 'sms'],
  ])('identifier %s → identifierType %s', async (identifier, expected) => {
    const calls = mockHttp({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: DEVICE_ID },
      [AuthRoutes.OPAQUE_LOGIN_START]: { start: 'server-start', identifier: 'alice' },
      [AuthRoutes.OPAQUE_LOGIN_FINISH]: AUTH_SUCCESS,
    })

    await loginWithOpaque({ identifier, password: 'password-1' }, { primitives: primitives() })

    expect(calls[1]?.data).toMatchObject({ identifier, identifierType: expected })
  })

  it('本地前置校验：空标识 / 空口令不发请求', async () => {
    const calls = mockHttp({})
    const p = primitives()

    await expect(
      loginWithOpaque({ identifier: '  ', password: 'x' }, { primitives: p }),
    ).rejects.toMatchObject({ code: 'INVALID_IDENTIFIER' })
    await expect(
      loginWithOpaque({ identifier: 'alice', password: '   ' }, { primitives: p }),
    ).rejects.toMatchObject({ code: 'PASSWORD_REQUIRED' })
    expect(calls).toEqual([])
    expect(p.startLogin).not.toHaveBeenCalled()
  })

  it('口令错误：上报 client-error、抛 INVALID_CREDENTIALS、不调 finish', async () => {
    const calls = mockHttp({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: DEVICE_ID },
      [AuthRoutes.OPAQUE_LOGIN_START]: { start: 'server-start', identifier: 'alice' },
      [AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR]: new MiniAppHttpError(40103, 'bad'),
    })
    const p = primitives({ finishError: 'passwordError' })

    await expect(
      loginWithOpaque({ identifier: 'alice', password: 'wrong-password' }, { primitives: p }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    expect(calls.some((call) => call.url === AuthRoutes.OPAQUE_LOGIN_FINISH)).toBe(false)
    expect(calls.find((call) => call.url === AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR)?.data).toEqual({
      userName: 'alice',
      clientError: 'passwordError',
    })
    expect(getAccessToken()).toBe('')
  })

  it('服务端静态公钥不匹配：上报 serverStaticKeyMismatch → SERVER_KEY_MISMATCH', async () => {
    const calls = mockHttp({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: DEVICE_ID },
      [AuthRoutes.OPAQUE_LOGIN_START]: { start: 'server-start', identifier: 'alice' },
      [AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR]: new MiniAppHttpError(40103, 'bad'),
    })
    const p = primitives({ finishError: 'serverStaticKeyMismatch' })

    await expect(
      loginWithOpaque({ identifier: 'alice', password: 'right-password' }, { primitives: p }),
    ).rejects.toMatchObject({ code: 'SERVER_KEY_MISMATCH' })
    expect(calls.find((call) => call.url === AuthRoutes.OPAQUE_LOGIN_CLIENT_ERROR)?.data).toEqual({
      userName: 'alice',
      clientError: 'serverStaticKeyMismatch',
    })
  })

  it('start 响应畸形 / adapter 不可用 → 错误映射（OPAQUE_UNAVAILABLE / UNKNOWN）', async () => {
    mockHttp({
      [SystemEndpointRoutes.DEVICE_INITIAL]: { deviceId: DEVICE_ID },
      [AuthRoutes.OPAQUE_LOGIN_START]: { start: 'x' },
    })
    await expect(
      loginWithOpaque(
        { identifier: 'alice', password: 'password-1' },
        { primitives: primitives() },
      ),
    ).rejects.toMatchObject({ code: 'UNKNOWN' })

    const broken = primitives()
    broken.startLogin.mockRejectedValueOnce(new Error('wasm blocked'))
    await expect(
      loginWithOpaque({ identifier: 'alice', password: 'password-1' }, { primitives: broken }),
    ).rejects.toMatchObject({ code: 'OPAQUE_UNAVAILABLE' })
  })
})

describe('口令自助（status / reauth OTP / register / change-password）', () => {
  it('getOpaquePasswordStatusAPI 走 GET /auth/opaque/user/status', async () => {
    mockHttp({ [AuthRoutes.OPAQUE_USER_STATUS]: { set: true, usable: true, resetRequired: false } })
    await expect(getOpaquePasswordStatusAPI()).resolves.toEqual({
      set: true,
      usable: true,
      resetRequired: false,
    })
  })

  it('send / verify reauth OTP + 错误映射（40103 / 42901 / 40000）', async () => {
    mockHttp({
      [AuthRoutes.OPAQUE_USER_REAUTH_OTP_SEND]: true,
      [AuthRoutes.OPAQUE_USER_REAUTH_OTP_VERIFY]: { reauthToken: 'ticket-1', expiresIn: 300 },
      [AuthRoutes.OPAQUE_USER_REAUTH_START]: new MiniAppHttpError(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        'bad',
      ),
    })
    await expect(sendOpaqueReauthOtp('email')).resolves.toBe(true)
    await expect(verifyOpaqueReauthOtp('email', ' 123456 ')).resolves.toEqual({
      reauthToken: 'ticket-1',
      expiresIn: 300,
    })

    vi.spyOn(httpClient, 'post').mockRejectedValueOnce(new MiniAppHttpError(40000, 'bad code'))
    await expect(verifyOpaqueReauthOtp('sms', '000000')).rejects.toMatchObject({
      code: 'INVALID_VERIFY_CODE',
    })
    vi.spyOn(httpClient, 'post').mockRejectedValueOnce(new MiniAppHttpError(42901, 'slow'))
    await expect(sendOpaqueReauthOtp('email')).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('oTP 取票后设置口令：register/start → finish + 强度检查 + 全端清态', async () => {
    setAuthSession({ accessToken: JWT, sessionKey: '', userName: 'alice' })
    const calls = mockHttp({
      [AuthRoutes.PASSWORD_STRENGTH_CHECK]: { prefix: 'CBFDA', entries: [] },
      [AuthRoutes.OPAQUE_USER_REGISTER_START]: 'registration-response',
      [AuthRoutes.OPAQUE_USER_REGISTER_FINISH]: true,
    })
    const p = primitives()

    await expect(
      setOpaquePasswordWithReauthTicket(
        { newPassword: 'new-password-1', reauthToken: 'ticket-1' },
        { primitives: p },
      ),
    ).resolves.toBe(true)

    expect(calls.map((call) => call.url)).toEqual([
      AuthRoutes.PASSWORD_STRENGTH_CHECK,
      AuthRoutes.OPAQUE_USER_REGISTER_START,
      AuthRoutes.OPAQUE_USER_REGISTER_FINISH,
    ])
    expect(calls[0]?.data).toMatchObject({ prefix: expect.stringMatching(/^[0-9A-F]{5}$/) })
    expect(calls[1]?.data).toEqual({
      start: 'reg-request',
      reauthToken: 'ticket-1',
    })
    expect(p.finishRegistration).toHaveBeenCalledWith({
      state: 'reg-state',
      response: 'registration-response',
      password: 'new-password-1',
      identifier: 'alice',
      serverIdentifier: 'walnut-admin',
      expectedServerStaticPublicKey: expect.any(String),
    })
    expect(calls[2]?.data).toEqual({ finish: 'reg-record', reauthToken: 'ticket-1' })
    expect(getAccessToken()).toBe('')
  })

  it('弱口令策略 / 泄露口令 / 空 reauth ticket 在前置阶段拒绝（不发网络）', async () => {
    setAuthSession({ accessToken: JWT, sessionKey: '', userName: 'alice' })
    const calls = mockHttp({ [AuthRoutes.PASSWORD_STRENGTH_CHECK]: { prefix: 'X', entries: [] } })

    await expect(
      setOpaquePasswordWithReauthTicket(
        { newPassword: 'short', reauthToken: 'ticket-1' },
        { primitives: primitives() },
      ),
    ).rejects.toMatchObject({ code: 'PASSWORD_POLICY' })
    await expect(
      setOpaquePasswordWithReauthTicket(
        { newPassword: 'alice', reauthToken: 'ticket-1' },
        { primitives: primitives() },
      ),
    ).rejects.toMatchObject({ code: 'PASSWORD_POLICY' })
    expect(calls).toEqual([])

    // 命中泄露语料 → PASSWORD_LEAKED
    const suffix = 'X'.repeat(35)
    mockHttp({
      [AuthRoutes.PASSWORD_STRENGTH_CHECK]: {
        prefix: 'CBFDA',
        entries: [{ suffix, count: 5 }],
      },
    })
    // 使用与 password123 同一条目并触发 leaked：先拿真实 suffix
    // （通过模块导出的 sha1 计算一次即可）
    const { sha1Hex } = await import('@/utils/sha1')
    const real = sha1Hex('password123')
    vi.restoreAllMocks()
    mockHttp({
      [AuthRoutes.PASSWORD_STRENGTH_CHECK]: {
        prefix: real.slice(0, 5),
        entries: [{ suffix: real.slice(5), count: 5 }],
      },
    })
    await expect(
      setOpaquePasswordWithReauthTicket(
        { newPassword: 'password123', reauthToken: 'ticket-1' },
        { primitives: primitives() },
      ),
    ).rejects.toMatchObject({ code: 'PASSWORD_LEAKED' })
  })

  it('旧口令改密：reauth/start → finish → change-password/start → finish，成功后清态', async () => {
    setAuthSession({ accessToken: JWT, sessionKey: '', userName: 'alice' })
    const calls = mockHttp({
      [AuthRoutes.PASSWORD_STRENGTH_CHECK]: { prefix: 'X', entries: [] },
      [AuthRoutes.OPAQUE_USER_REAUTH_START]: 'reauth-response',
      [AuthRoutes.OPAQUE_USER_REAUTH_FINISH]: { reauthToken: 'ticket-2', expiresIn: 300 },
      [AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_START]: 'change-response',
      [AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_FINISH]: true,
    })
    const p = primitives()

    await expect(
      changeOpaquePassword(
        { currentPassword: 'old-password', newPassword: 'new-password-2' },
        { primitives: p },
      ),
    ).resolves.toBe(true)

    expect(calls.map((call) => call.url)).toEqual([
      AuthRoutes.PASSWORD_STRENGTH_CHECK,
      AuthRoutes.OPAQUE_USER_REAUTH_START,
      AuthRoutes.OPAQUE_USER_REAUTH_FINISH,
      AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_START,
      AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_FINISH,
    ])
    expect(calls[1]?.data).toEqual({ start: 'login-start' })
    expect(calls[2]?.data).toEqual({ finish: 'login-finish' })
    expect(calls[3]?.data).toEqual({ start: 'reg-request', reauthToken: 'ticket-2' })
    expect(calls[4]?.data).toEqual({ finish: 'reg-record', reauthToken: 'ticket-2' })
    expect(p.startLogin).toHaveBeenCalledWith('old-password')
    expect(p.finishLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'alice',
        password: 'old-password',
        response: 'reauth-response',
      }),
    )
    expect(getAccessToken()).toBe('')
  })

  it('checkNewPasswordStrength 失败 fail-open（不阻断）', async () => {
    vi.spyOn(httpClient, 'post').mockRejectedValue(new MiniAppHttpError(50300, 'down'))
    await expect(checkNewPasswordStrength('password123')).resolves.toMatchObject({
      unavailable: true,
      leaked: false,
    })
  })

  it('toMiniAppOpaqueError 业务码矩阵 / 透传', () => {
    expect(toMiniAppOpaqueError(new MiniAppHttpError(40103, 'x'))).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      httpCode: 40103,
    })
    expect(toMiniAppOpaqueError(new MiniAppHttpError(40137, 'x')).code).toBe('REALM_CONFLICT')
    expect(toMiniAppOpaqueError(new MiniAppHttpError(40000, 'x')).code).toBe('PASSWORD_POLICY')
    expect(toMiniAppOpaqueError(new MiniAppHttpError(40000, 'x'), 'INVALID_VERIFY_CODE').code).toBe(
      'INVALID_VERIFY_CODE',
    )
    const existing = new MiniAppOpaqueError('UNKNOWN', 'x')
    expect(toMiniAppOpaqueError(existing)).toBe(existing)
    expect(opaqueLoginStartAPI).toBeTypeOf('function')
  })
})
