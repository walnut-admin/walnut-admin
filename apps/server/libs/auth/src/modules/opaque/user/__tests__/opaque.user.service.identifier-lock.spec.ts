import * as opaque from '@serenity-kit/opaque'
import { WalnutAdminExceptionCacheError } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserService } from '../opaque.user.service'

/**
 * S3-3：identifier 维度锁定只接收「真正的凭据校验失败」。
 * - 没走过 /start 的 finish（state 缺失）→ 40103，但**不**打锁定标记；
 * - 未知用户 / 口令错误（OPAQUE 的 `Error in validating credentials`）→ 打标记；
 * - base64/类型等参数错误 → 不打标记（匿名可打，不能用来锁任意账号）。
 *
 * 标记由 auth guard 读取后传给 `recordAuth({ countTowardsIdentifierLock })`。
 */

const APP_NAME = 'spec-app'
const USER_NAME = 'alice'
const PASSWORD = 'spec-correct-password-123'
const IP = '203.0.113.7'

let registrationRecord = ''
let serverSetup = ''

beforeAll(async () => {
  await opaque.ready
  serverSetup = opaque.server.createSetup()

  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
    password: PASSWORD,
  })
  const { registrationResponse } = opaque.server.createRegistrationResponse({
    serverSetup,
    userIdentifier: USER_NAME,
    registrationRequest,
  })
  registrationRecord = opaque.client.finishRegistration({
    clientRegistrationState,
    registrationResponse,
    password: PASSWORD,
    identifiers: { client: USER_NAME, server: APP_NAME },
  }).registrationRecord
})

interface IHarnessOptions {
  serverLoginState: string | null
  user: { id: string; userName: string } | null
}

function createHarness(options: IHarnessOptions) {
  const takeOpaqueServerStateCache = vi.fn(async () => options.serverLoginState)
  const cache = {
    takeOpaqueServerStateCache,
    getOpaqueServerStateCache: takeOpaqueServerStateCache,
    setOpaqueSessionKeyCache: vi.fn(async () => undefined),
    delOpaqueServerStateCache: vi.fn(async () => undefined),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => ({ userId: 'user-1' })),
  }
  const loginAttemptGuard = {
    assertIdentifierNotLocked: vi.fn(async () => undefined),
    clearIdentifierFailures: vi.fn(async () => undefined),
  }
  const service = new AuthOpaqueUserService(
    cache as never,
    userShared as never,
    { getAppName: () => APP_NAME } as never,
    {
      findUserByUserName: vi.fn(async () => options.user),
    } as never,
    loginAttemptGuard,
    { assertLoginEntryAllowed: vi.fn(async () => undefined) } as never,
  )

  return { service, cache, userShared, loginAttemptGuard }
}

function realServerLoginState(): string {
  const { startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
  const { serverLoginState } = opaque.server.startLogin({
    userIdentifier: USER_NAME,
    registrationRecord,
    serverSetup,
    startLoginRequest,
    identifiers: { client: USER_NAME, server: APP_NAME },
  })
  return serverLoginState
}

/** 合法格式、但来自另一条 handshake 的 finish（server 校验凭据失败） */
function validFormatCredentialFailure(): string {
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password: PASSWORD })
  const { loginResponse } = opaque.server.startLogin({
    userIdentifier: USER_NAME,
    registrationRecord,
    serverSetup,
    startLoginRequest,
    identifiers: { client: USER_NAME, server: APP_NAME },
  })
  const result = opaque.client.finishLogin({
    clientLoginState,
    loginResponse,
    password: PASSWORD,
    identifiers: { client: USER_NAME, server: APP_NAME },
  })
  if (!result) throw new Error('opaque client finishLogin should succeed')
  return result.finishLoginRequest
}

function markerOf(error: unknown): boolean | undefined {
  return (error as { countTowardsIdentifierLock?: boolean } | undefined)?.countTowardsIdentifierLock
}

describe('authOpaqueUserService：identifier 锁定只认凭据校验失败（S3-3）', () => {
  it('state 缺失（没走过 /start）→ 40103 但不打锁定标记', async () => {
    const { service, loginAttemptGuard } = createHarness({ serverLoginState: null, user: null })
    const error = await service
      .validateOpaqueUser(USER_NAME, 'any-finish', 'device-1', undefined, IP)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(markerOf(error)).toBeUndefined()
    // 硬拒绝闸按 identifier + 来源 IP 查询（不是全局 identifier）
    expect(loginAttemptGuard.assertIdentifierNotLocked).toHaveBeenCalledWith(USER_NAME, IP)
  })

  it('未知用户 → 40103 且打锁定标记（凭据失败口径）', async () => {
    const { service } = createHarness({
      serverLoginState: realServerLoginState(),
      user: null,
    })
    const error = await service
      .validateOpaqueUser(USER_NAME, 'any-finish', 'device-1', undefined, IP)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(markerOf(error)).toBe(true)
  })

  it('state 消费遇到 Redis 故障 → 受控 50002（CacheError），不按 40103 计数', async () => {
    const { service, cache, loginAttemptGuard } = createHarness({
      serverLoginState: null,
      user: { id: 'user-1', userName: USER_NAME },
    })
    cache.takeOpaqueServerStateCache.mockRejectedValueOnce(new WalnutAdminExceptionCacheError())

    const error = await service
      .validateOpaqueUser(USER_NAME, 'any-finish', 'device-1', undefined, IP)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionCacheError)
    expect((error as WalnutAdminExceptionCacheError).getResponse()).toMatchObject({
      errCode: 50002,
    })
    expect(markerOf(error)).toBeUndefined()
    expect(loginAttemptGuard.assertIdentifierNotLocked).toHaveBeenCalledWith(USER_NAME, IP)
  })

  it('base64/协议形态错误 → 40103 但不打锁定标记', async () => {
    const { service } = createHarness({
      serverLoginState: realServerLoginState(),
      user: { id: 'user-1', userName: USER_NAME },
    })
    const error = await service
      .validateOpaqueUser(USER_NAME, '%%%not-base64%%%', 'device-1', undefined, IP)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(markerOf(error)).toBeUndefined()
  })

  it('口令证明错误（合法格式，server 校验凭据失败）→ 40103 且打锁定标记', async () => {
    const { service } = createHarness({
      serverLoginState: realServerLoginState(),
      user: { id: 'user-1', userName: USER_NAME },
    })
    const error = await service
      .validateOpaqueUser(USER_NAME, validFormatCredentialFailure(), 'device-1', undefined, IP)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(markerOf(error)).toBe(true)
  })
})
