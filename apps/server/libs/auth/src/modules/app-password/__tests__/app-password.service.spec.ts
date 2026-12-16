import {
  WalnutAdminExceptionBadRequest,
  WalnutAdminExceptionTooManyRequestsRateLimited,
} from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionIdentityRealmConflict,
  WalnutAdminExceptionInvalidCredential,
} from '@walnut-server/exceptions/business/auth'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_REAUTH_OPERATION } from '../../password/auth-password.service'
import { APP_PASSWORD_IDENTITY_FORMAT } from '../app-password.const'
import { hashAppPassword } from '../app-password.hash'
import { AppPasswordService } from '../app-password.service'

const USER_ID = '11111111-1111-5111-8111-111111111111'
const IDENTIFIER = 'b4@example.com'
const DEVICE_ID = 'd1_test_device'
const IP = '127.0.0.1'

function createHarness() {
  const cacheService = {
    getNumber: vi.fn(async (_key: string) => 0),
    incr: vi.fn(async (_key: string, _ttlSeconds: number) => 1),
    del: vi.fn(async (_key: string) => null),
  }

  const appSettingsService = {
    getAuthPasswordConfig: vi.fn(async () => ({ authEnable: 1 })),
  }

  const user = { id: USER_ID, userName: 'b4-user', realm: 'app', status: true }
  const userRepo = {
    findUserByUserId: vi.fn(async () => user),
  }

  const passwordRow = {
    id: 'row-1',
    userId: USER_ID,
    type: 'password',
    purpose: 'login',
    metadata: { format: APP_PASSWORD_IDENTITY_FORMAT },
    status: true,
    verified: true,
  }
  const userIdentityRepo = {
    findByUserIdTypeAndPurpose: vi.fn(async () => passwordRow),
    getValueByUserIdTypeAndPurpose: vi.fn(async () => 'encrypted'),
    upsertIdentity: vi.fn(async (payload: unknown) => payload as never),
  }

  const userIdentitySharedService = {
    normalizeLoginValue: vi.fn((_type: string, value: string) => value.trim().toLowerCase()),
    findLoginIdentity: vi.fn(async () => ({
      identity: { userId: USER_ID, status: true, verified: true },
      normalized: IDENTIFIER,
      canonicalHash: 'canonical',
      matched: 'canonical' as const,
    })),
    decryptValue: vi.fn((value: string) => value.replace('encrypted:', '')),
    encryptValue: vi.fn((value: string) => `encrypted:${value}`),
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
  }

  const authPolicyService = {
    assertLoginEntryAllowed: vi.fn(async () => undefined),
  }

  const authPasswordService = {
    consumeReauthTicket: vi.fn(async () => undefined),
    sendReauthOtp: vi.fn(async () => true),
    verifyReauthOtp: vi.fn(async () => ({ reauthToken: 'ticket', expiresIn: 300 })),
  }

  const authRefreshRepo = {
    lockUserSessionScope: vi.fn(async () => undefined),
    findAllRTForUser: vi.fn(async () => [{ deviceId: DEVICE_ID, clientType: 'miniapp' }]),
    updateRevokedAndReason: vi.fn(async () => true),
  }

  const cacheAuthzService = {
    bumpVersion: vi.fn(async () => 1),
  }

  const service = new AppPasswordService(
    cacheService as never,
    appSettingsService as never,
    userRepo as never,
    userIdentityRepo as never,
    userIdentitySharedService as never,
    authPolicyService as never,
    authPasswordService as never,
    authRefreshRepo as never,
    cacheAuthzService as never,
  )

  return {
    service,
    cacheService,
    userRepo,
    userIdentityRepo,
    userIdentitySharedService,
    authPolicyService,
    authPasswordService,
    authRefreshRepo,
    cacheAuthzService,
  }
}

async function primeStoredHash(harness: ReturnType<typeof createHarness>, password: string) {
  const payload = await hashAppPassword(password)
  harness.userIdentitySharedService.decryptValue.mockReturnValue(JSON.stringify(payload))
}

describe('app password service', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('未知标识：假校验后 40103，并记三档失败计数', async () => {
    const h = createHarness()
    h.userIdentitySharedService.findLoginIdentity.mockResolvedValueOnce(null as never)

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'whatever-password-2026',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(h.cacheService.incr).toHaveBeenCalledTimes(3)
    expect(h.userRepo.findUserByUserId).not.toHaveBeenCalled()
  })

  it('限流在 KDF 之前：任一维度达到阈值直接 42901，不查 identity', async () => {
    const h = createHarness()
    h.cacheService.getNumber.mockResolvedValueOnce(10)

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'whatever-password-2026',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)

    expect(h.userIdentitySharedService.findLoginIdentity).not.toHaveBeenCalled()
    expect(h.cacheService.incr).not.toHaveBeenCalled()
  })

  it('口令正确：清三档计数并返回 userId', async () => {
    const h = createHarness()
    await primeStoredHash(h, 'correct-horse-battery')

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'correct-horse-battery',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).resolves.toEqual({ userId: USER_ID })

    expect(h.authPolicyService.assertLoginEntryAllowed).toHaveBeenCalledOnce()
    expect(h.cacheService.del).toHaveBeenCalledTimes(3)
  })

  it('口令正确但跨 realm：40137（不覆盖错误、不清计数）', async () => {
    const h = createHarness()
    await primeStoredHash(h, 'correct-horse-battery')
    h.authPolicyService.assertLoginEntryAllowed.mockRejectedValueOnce(
      new WalnutAdminExceptionIdentityRealmConflict(),
    )

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'correct-horse-battery',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionIdentityRealmConflict)

    expect(h.cacheService.del).not.toHaveBeenCalled()
  })

  it('错误口令：40103 + 记失败', async () => {
    const h = createHarness()
    await primeStoredHash(h, 'correct-horse-battery')

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'wrong-password-2026',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(h.cacheService.incr).toHaveBeenCalledTimes(3)
  })

  it('登录 identity 被禁用（status=false）→ 40103 且记失败（即使口令正确，BE-06）', async () => {
    const h = createHarness()
    await primeStoredHash(h, 'correct-horse-battery')
    h.userIdentitySharedService.findLoginIdentity.mockResolvedValueOnce({
      identity: { userId: USER_ID, status: false, verified: true },
      normalized: IDENTIFIER,
      canonicalHash: 'canonical',
      matched: 'canonical',
    } as never)

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'correct-horse-battery',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(h.userRepo.findUserByUserId).not.toHaveBeenCalled()
    expect(h.cacheService.incr).toHaveBeenCalledTimes(3)
  })

  it('登录 identity 未验证（verified=false）→ 40103（统一 verified 语义，BE-06）', async () => {
    const h = createHarness()
    await primeStoredHash(h, 'correct-horse-battery')
    h.userIdentitySharedService.findLoginIdentity.mockResolvedValueOnce({
      identity: { userId: USER_ID, status: true, verified: false },
      normalized: IDENTIFIER,
      canonicalHash: 'canonical',
      matched: 'canonical',
    } as never)

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'correct-horse-battery',
        deviceId: DEVICE_ID,
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
  })

  it('password identity 被禁用 / 未验证 → 40103（BE-06）', async () => {
    for (const patch of [
      { status: false, verified: true },
      { status: true, verified: false },
    ]) {
      const h = createHarness()
      await primeStoredHash(h, 'correct-horse-battery')
      h.userIdentityRepo.findByUserIdTypeAndPurpose.mockResolvedValueOnce({
        id: 'row-1',
        userId: USER_ID,
        type: 'password',
        purpose: 'login',
        metadata: { format: APP_PASSWORD_IDENTITY_FORMAT },
        ...patch,
      })

      await expect(
        h.service.validateLogin({
          type: 'email',
          identifier: IDENTIFIER,
          password: 'correct-horse-battery',
          deviceId: DEVICE_ID,
          ip: IP,
          clientType: 'miniapp',
        }),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    }
  })

  it('set：现有 password 行不是 app 格式（OPAQUE）→ 40103，不覆盖', async () => {
    const h = createHarness()
    h.userIdentityRepo.findByUserIdTypeAndPurpose.mockResolvedValueOnce({
      id: 'row-1',
      userId: USER_ID,
      metadata: {},
    } as never)

    await expect(
      h.service.setPassword({
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        password: 'correct-horse-battery',
        reauthToken: 'ticket',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(h.authPasswordService.consumeReauthTicket).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      'sid-1',
      AUTH_REAUTH_OPERATION.APP_PASSWORD_SET,
      'ticket',
    )
    expect(h.userIdentityRepo.upsertIdentity).not.toHaveBeenCalled()
  })

  it('set：user 行缺失 → fakeVerify + 40103，且不消费 ticket（与 change 同口径）', async () => {
    const h = createHarness()
    h.userRepo.findUserByUserId.mockResolvedValueOnce(null as never)

    await expect(
      h.service.setPassword({
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        password: 'correct-horse-battery',
        reauthToken: 'ticket',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(h.authPasswordService.consumeReauthTicket).not.toHaveBeenCalled()
    expect(h.userIdentityRepo.findByUserIdTypeAndPurpose).not.toHaveBeenCalled()
    expect(h.userIdentityRepo.upsertIdentity).not.toHaveBeenCalled()
    expect(h.authRefreshRepo.updateRevokedAndReason).not.toHaveBeenCalled()
  })

  it('set：消费 ticket → upsert app 格式 → security-policy 全端下线', async () => {
    const h = createHarness()

    await expect(
      h.service.setPassword({
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        password: 'correct-horse-battery',
        reauthToken: 'ticket',
      }),
    ).resolves.toBe(true)

    const payload = h.userIdentityRepo.upsertIdentity.mock.calls[0]?.[0] as {
      type: string
      purpose: string
      metadata: { format: string }
      value: string
      valueHash: string
      maskedValue: string
    }

    expect(payload.type).toBe('password')
    expect(payload.purpose).toBe('login')
    expect(payload.metadata.format).toBe(APP_PASSWORD_IDENTITY_FORMAT)
    expect(payload.value.startsWith('encrypted:')).toBe(true)
    expect(payload.valueHash).toBe(`hash:app-password:${USER_ID}`)
    expect(payload.maskedValue).toBe('********')

    expect(h.authRefreshRepo.lockUserSessionScope).toHaveBeenCalledWith(USER_ID, undefined)
    expect(h.authRefreshRepo.updateRevokedAndReason).toHaveBeenCalledWith(
      USER_ID,
      DEVICE_ID,
      true,
      undefined,
      'updatePass',
    )
    expect(h.cacheAuthzService.bumpVersion).toHaveBeenCalledWith(USER_ID)
  })

  it('change：当前口令错误 40103；正确则写新哈希并下线', async () => {
    const h = createHarness()
    await primeStoredHash(h, 'old-password-2026')

    await expect(
      h.service.changePassword({
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        currentPassword: 'wrong-password-2026',
        newPassword: 'new-password-2026',
        ip: IP,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    expect(h.userIdentityRepo.upsertIdentity).not.toHaveBeenCalled()

    await expect(
      h.service.changePassword({
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        currentPassword: 'old-password-2026',
        newPassword: 'new-password-2026',
        ip: IP,
      }),
    ).resolves.toBe(true)

    expect(h.userIdentityRepo.upsertIdentity).toHaveBeenCalledOnce()
    expect(h.authRefreshRepo.updateRevokedAndReason).toHaveBeenCalledOnce()
    expect(h.cacheAuthzService.bumpVersion).toHaveBeenCalledOnce()
  })

  it('reauth：send 复用 AuthPasswordService；verify 绑定 app-password-set operation', async () => {
    const h = createHarness()

    await h.service.sendReauthOtp(USER_ID, 'email', 'zh_CN')
    expect(h.authPasswordService.sendReauthOtp).toHaveBeenCalledWith(USER_ID, 'email', 'zh_CN')

    await h.service.verifyReauthOtp({
      userId: USER_ID,
      type: 'email',
      verifyCode: '123456',
      deviceId: DEVICE_ID,
      sessionId: 'sid-1',
    })

    expect(h.authPasswordService.verifyReauthOtp).toHaveBeenCalledWith(
      USER_ID,
      'email',
      '123456',
      DEVICE_ID,
      'sid-1',
      AUTH_REAUTH_OPERATION.APP_PASSWORD_SET,
    )
  })

  it('deviceId 为空：跳过 device 维度，不共用共享的 DEVICE: 键', async () => {
    const h = createHarness()
    h.userIdentitySharedService.findLoginIdentity.mockResolvedValueOnce(null as never)

    await expect(
      h.service.validateLogin({
        type: 'email',
        identifier: IDENTIFIER,
        password: 'whatever-password-2026',
        deviceId: '',
        ip: IP,
        clientType: 'miniapp',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    const incrKeys = h.cacheService.incr.mock.calls.map(([key]) => key)
    expect(incrKeys).toHaveLength(2)
    expect(incrKeys.some((key) => key.includes(':DEVICE:'))).toBe(false)

    const readKeys = h.cacheService.getNumber.mock.calls.map(([key]) => key)
    expect(readKeys.some((key) => key.includes(':DEVICE:'))).toBe(false)
  })

  it('set：新口令与当前 userName 相同 → 40000（与 change 同口径），不消费 ticket', async () => {
    const h = createHarness()
    h.userRepo.findUserByUserId.mockResolvedValueOnce({
      id: USER_ID,
      userName: 'b4-app-user-name',
      realm: 'app',
      status: true,
    })

    await expect(
      h.service.setPassword({
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        password: 'b4-app-user-name',
        reauthToken: 'ticket',
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(h.authPasswordService.consumeReauthTicket).not.toHaveBeenCalled()
    expect(h.userIdentityRepo.upsertIdentity).not.toHaveBeenCalled()
  })
})
