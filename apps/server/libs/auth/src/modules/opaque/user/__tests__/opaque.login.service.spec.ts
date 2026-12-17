import type { EntityManager } from 'typeorm'
import * as opaque from '@serenity-kit/opaque'
import { WalnutAdminExceptionCacheError } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionInvalidCredential,
} from '@walnut-server/exceptions/business/auth'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readOpaqueAuditMeta } from '../../shared/opaque.audit'
import { AuthOpaqueLoginService, detectOpaqueIdentifierType } from '../opaque.login.service'

/**
 * 统一 OPAQUE 登录服务单测（解析 / 等时假路径 / finish 策略门槛 / 口令状态）。
 * 真实 HTTP + PG/Redis 全链在 API spec 覆盖；这里钉服务层编排语义。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const USER_NAME = 'canonical-user'
const EMAIL = 'canonical@example.com'
const DEVICE_ID = 'device-1'
const EM = { marker: 'em' } as unknown as EntityManager
const APP_NAME = 'spec-app'
const PASSWORD = 'spec-opaque-login-password'

let serverState = ''
let finishRequest = ''

beforeAll(async () => {
  await opaque.ready
  const serverSetup = opaque.server.createSetup()

  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
    password: PASSWORD,
  })
  const { registrationResponse } = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier: USER_NAME,
    registrationRequest,
  })
  const { registrationRecord } = opaque.client.finishRegistration({
    clientRegistrationState,
    registrationResponse,
    password: PASSWORD,
    identifiers: { client: USER_NAME, server: APP_NAME },
  })

  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
  const started = opaque.server.startLogin({
    userIdentifier: USER_NAME,
    registrationRecord,
    serverSetup,
    startLoginRequest,
    identifiers: { client: USER_NAME, server: APP_NAME },
  })
  serverState = started.serverLoginState
  const finished = opaque.client.finishLogin({
    clientLoginState,
    loginResponse: started.loginResponse,
    password: PASSWORD,
    identifiers: { client: USER_NAME, server: APP_NAME },
  })
  if (!finished) throw new Error('opaque client finishLogin should succeed')
  finishRequest = finished.finishLoginRequest
})

function stateOrThrow(): string {
  if (serverState === '') throw new Error('opaque server state not initialized')
  return serverState
}

interface IHarnessOptions {
  user?: { id: string; userName: string | null; status: boolean; realm: 'admin' | 'app' } | null
  foundIdentity?: {
    identity: { userId: string; verified: boolean; status: boolean }
  } | null
  passwordStatusRow?: {
    metadata?: Record<string, unknown>
    status?: boolean
    verified?: boolean
  } | null
  finishError?: Error
  policyError?: Error
}

function createHarness(options: IHarnessOptions = {}) {
  const defaultUser = {
    id: USER_ID,
    userName: USER_NAME,
    status: true,
    realm: 'app' as const,
  }
  const user = options.user === undefined ? defaultUser : options.user

  const opaqueCoreService = {
    startLoginResolved: vi.fn(async () => 'start-response'),
    finishLogin: vi.fn(async () => ({
      accessToken: 'at',
      refreshTokenJti: 'jti',
      clientType: 'mobile-app',
      authSessionKey: 'session-key',
    })),
    getAppName: () => APP_NAME,
  }
  const takeOpaqueServerStateCache = vi.fn(async (): Promise<string | null> => 'server-state')
  const cache = {
    takeOpaqueServerStateCache,
    getOpaqueServerStateCache: takeOpaqueServerStateCache,
    setOpaqueSessionKeyCache: vi.fn(async () => undefined),
    delOpaqueServerStateCache: vi.fn(async () => undefined),
  }
  const userRepo = {
    findUserByUserName: vi.fn(async () => user),
    findUserByUserId: vi.fn(async (id: string) =>
      id === USER_ID
        ? user
        : options.foundIdentity?.identity.userId === id
          ? user
          : options.foundIdentity?.identity.userId === USER_ID
            ? user
            : null,
    ),
  }
  const defaultPasswordRow = {
    metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
    status: true,
    verified: true,
  }
  const identityRepo = {
    findByUserIdTypeAndPurpose: vi.fn(async () =>
      options.passwordStatusRow === undefined ? defaultPasswordRow : options.passwordStatusRow,
    ),
  }
  const identityShared = {
    normalizeLoginValue: vi.fn((_type: string, value: string) => value.trim().toLowerCase()),
    findLoginIdentity: vi.fn(async () =>
      options.foundIdentity === undefined ? null : options.foundIdentity,
    ),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => ({
      userId: USER_ID,
      userName: USER_NAME,
      realm: user?.realm ?? 'app',
    })),
  }
  const authPolicyService = {
    assertLoginEntryAllowed: vi.fn(async () => {
      if (options.policyError !== undefined) throw options.policyError
    }),
  }
  const loginAttemptGuard = {
    assertIdentifierNotLocked: vi.fn(async () => undefined),
    clearIdentifierFailures: vi.fn(async () => undefined),
  }

  const service = new AuthOpaqueLoginService(
    cache as never,
    opaqueCoreService as never,
    userRepo as never,
    identityRepo as never,
    identityShared as never,
    userShared as never,
    authPolicyService as never,
    loginAttemptGuard,
  )

  return {
    service,
    opaqueCoreService,
    cache,
    userRepo,
    identityRepo,
    identityShared,
    userShared,
    authPolicyService,
    loginAttemptGuard,
  }
}

describe('detectOpaqueIdentifierType', () => {
  it('按输入形态自动识别：@ → email / 手机号 → sms / 其余 → userName', () => {
    expect(detectOpaqueIdentifierType('alice@example.com')).toBe('email')
    expect(detectOpaqueIdentifierType('+86 138 0000 0000')).toBe('sms')
    expect(detectOpaqueIdentifierType('alice-01')).toBe('userName')
  })
})

describe('authOpaqueLoginService.startLogin：canonical 解析与等时假路径', () => {
  it('userName 输入：canonical userName 作为缓存键 / OPAQUE identifier，返回 identifier', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
    })

    const result = await ctx.service.startLogin(
      { identifier: 'canonical-user', start: 'start-req' },
      DEVICE_ID,
      EM,
    )

    expect(result).toEqual({ start: 'start-response', identifier: USER_NAME })
    expect(ctx.opaqueCoreService.startLoginResolved).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({ id: USER_ID }),
        cacheIdentifier: USER_NAME,
        userIdentifier: USER_NAME,
      }),
    )
  })

  it('已验证邮箱输入：解析账号后返回 canonical userName（不是邮箱）', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
      foundIdentity: { identity: { userId: USER_ID, verified: true, status: true } },
    })

    const result = await ctx.service.startLogin(
      { identifier: EMAIL, identifierType: 'email', start: 'start-req' },
      DEVICE_ID,
      EM,
    )

    expect(result.identifier).toBe(USER_NAME)
    expect(ctx.identityShared.findLoginIdentity).toHaveBeenCalledWith('emailAddress', EMAIL, EM)
  })

  it('未知 / 停用 / 未验证身份：传 fake digest 给 core 等时计算，不暴露原始邮箱', async () => {
    const unknown = createHarness({
      user: null,
      foundIdentity: null,
    })
    await expect(
      unknown.service.startLogin(
        { identifier: EMAIL, identifierType: 'email', start: 'start-req' },
        DEVICE_ID,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    const call = (
      unknown.opaqueCoreService.startLoginResolved.mock.calls as unknown as Array<
        [{ user: unknown; cacheIdentifier: string; logIdentifier: string }]
      >
    )[0]?.[0] as {
      user: unknown
      cacheIdentifier: string
      logIdentifier: string
    }
    expect(call.user).toBeNull()
    expect(call.cacheIdentifier).toMatch(/^opaque-fake-[0-9a-f]{64}$/)
    expect(call.cacheIdentifier).not.toContain(EMAIL)
    expect(call.logIdentifier).toBe(call.cacheIdentifier)

    // 身份不可用（verified=false）同样走 fake 路径
    const unverified = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
      foundIdentity: { identity: { userId: USER_ID, verified: false, status: true } },
    })
    await expect(
      unverified.service.startLogin(
        { identifier: EMAIL, identifierType: 'email', start: 'start-req' },
        DEVICE_ID,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(
      (
        unverified.opaqueCoreService.startLoginResolved.mock.calls as unknown as Array<
          [Record<string, unknown>]
        >
      )[0]?.[0],
    ).toMatchObject({
      user: null,
      cacheIdentifier: expect.stringMatching(/^opaque-fake-/),
    })
  })

  it('停用账号（status=false）：按不可用处理（等时假路径）', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: false, realm: 'admin' },
    })
    await expect(
      ctx.service.startLogin({ identifier: USER_NAME, start: 'start-req' }, DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.opaqueCoreService.startLoginResolved).toHaveBeenCalledWith(
      expect.objectContaining({ user: null }),
    )
  })
})

describe('authOpaqueLoginService.finishLogin：口令证明 → 入口策略 → 签发', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('策略通过：验口令 → assertLoginEntryAllowed（实际 realm / mobile-app / opaque）→ core.finishLogin 签发', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
    })
    ctx.cache.getOpaqueServerStateCache.mockResolvedValue(stateOrThrow())
    ctx.opaqueCoreService.finishLogin.mockResolvedValue({
      accessToken: 'at',
      refreshTokenJti: 'jti',
      clientType: 'mobile-app',
      authSessionKey: 'session-key',
    })

    const result = await ctx.service.finishLogin(
      { userName: USER_NAME, finish: finishRequest },
      DEVICE_ID,
      'mobile-app',
      '203.0.113.7',
      EM,
    )

    expect(result.payload).toMatchObject({ userId: USER_ID, userName: USER_NAME, realm: 'app' })
    expect(result.tokens.accessToken).toBe('at')
    expect(ctx.authPolicyService.assertLoginEntryAllowed).toHaveBeenCalledWith({
      userRealm: 'app',
      clientType: 'mobile-app',
      channel: 'opaque',
      userId: USER_ID,
    })
    expect(ctx.cache.setOpaqueSessionKeyCache).toHaveBeenCalledWith(
      USER_NAME,
      DEVICE_ID,
      expect.any(String),
    )
    expect(ctx.opaqueCoreService.finishLogin).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, userName: USER_NAME }),
      DEVICE_ID,
      EM,
      undefined,
    )
    expect(ctx.loginAttemptGuard.clearIdentifierFailures).toHaveBeenCalledWith(
      USER_NAME,
      '203.0.113.7',
    )
    expect(ctx.cache.takeOpaqueServerStateCache).toHaveBeenCalledWith(USER_NAME, DEVICE_ID)
  })

  it('缺失 server state：40103，不进入协议核，不签发', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
    })
    ctx.cache.getOpaqueServerStateCache.mockResolvedValueOnce(null)
    await expect(
      ctx.service.finishLogin(
        { userName: USER_NAME, finish: finishRequest },
        DEVICE_ID,
        'mobile-app',
        '203.0.113.7',
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.authPolicyService.assertLoginEntryAllowed).not.toHaveBeenCalled()
    expect(ctx.opaqueCoreService.finishLogin).not.toHaveBeenCalled()
  })

  it('redis 读 state 故障：受控 50002（CacheError），不伪装成 40103 凭据失败', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
    })
    ctx.cache.takeOpaqueServerStateCache.mockRejectedValueOnce(new WalnutAdminExceptionCacheError())
    const caught = await ctx.service
      .finishLogin(
        { userName: USER_NAME, finish: finishRequest },
        DEVICE_ID,
        'mobile-app',
        '203.0.113.7',
        EM,
      )
      .catch((e: unknown) => e)

    expect(caught).toBeInstanceOf(WalnutAdminExceptionCacheError)
    expect((caught as WalnutAdminExceptionCacheError).getResponse()).toMatchObject({
      errCode: 50002,
    })
    expect(caught).not.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.opaqueCoreService.finishLogin).not.toHaveBeenCalled()
    expect(ctx.userRepo.findUserByUserName).not.toHaveBeenCalled()
  })

  it('入口策略拒绝（40122）：原样抛出且携带 app realm 审计元信息（标识摘要）', async () => {
    const policyError = new WalnutAdminExceptionClientNotAllowed()
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
      policyError,
    })
    ctx.cache.getOpaqueServerStateCache.mockResolvedValue(stateOrThrow())

    const caught = await ctx.service
      .finishLogin(
        { userName: USER_NAME, finish: finishRequest },
        DEVICE_ID,
        'admin-desktop',
        '203.0.113.7',
        EM,
      )
      .catch((e: unknown) => e)

    expect(caught).toBe(policyError)
    expect(readOpaqueAuditMeta(caught)).toMatchObject({
      realm: 'app',
      userId: USER_ID,
      identifier: expect.not.stringContaining(USER_NAME),
    })
    expect(ctx.opaqueCoreService.finishLogin).not.toHaveBeenCalled()
  })

  it('账号不存在：40103 且标记 identifier 锁定失败', async () => {
    const ctx = createHarness({ user: null })
    const error = await ctx.service
      .finishLogin(
        { userName: USER_NAME, finish: finishRequest },
        DEVICE_ID,
        'mobile-app',
        '203.0.113.7',
        EM,
      )
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect((error as { countTowardsIdentifierLock?: boolean }).countTowardsIdentifierLock).toBe(
      true,
    )
  })

  it('finish 纵深格式门禁：password 行是未知格式（非 opaque-v1）→ 40103，不进入协议核', async () => {
    const ctx = createHarness({
      user: { id: USER_ID, userName: USER_NAME, status: true, realm: 'app' },
      passwordStatusRow: {
        metadata: { format: 'future-format-v9' },
        status: true,
        verified: true,
      },
    })
    ctx.cache.getOpaqueServerStateCache.mockResolvedValue(stateOrThrow())

    await expect(
      ctx.service.finishLogin(
        { userName: USER_NAME, finish: finishRequest },
        DEVICE_ID,
        'admin-web',
        '203.0.113.7',
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(ctx.authPolicyService.assertLoginEntryAllowed).not.toHaveBeenCalled()
    expect(ctx.opaqueCoreService.finishLogin).not.toHaveBeenCalled()
    expect(ctx.cache.takeOpaqueServerStateCache).toHaveBeenCalledWith(USER_NAME, DEVICE_ID)
  })

  it.each([
    ['缺 format', {}],
    ['未知格式（非 opaque-v1）', { format: 'future-format-v9' }],
  ])(
    'getPasswordStatus：%s 行 → set=true / usable=false / resetRequired=true',
    async (_label, metadata) => {
      const ctx = createHarness({
        passwordStatusRow: {
          metadata,
          status: true,
          verified: true,
        },
      })
      await expect(ctx.service.getPasswordStatus(USER_ID)).resolves.toEqual({
        set: true,
        usable: false,
        resetRequired: true,
      })
    },
  )
})
