import { WalnutAdminExceptionSignupBanned } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { OtpService } from '../otp.service'

/**
 * OTP 发送前注册校验（BE-02 / BE-06）：禁用身份静默不发码；未知标识受
 * newUserSignup（app）与显式 adminSignup（admin 载体）双重门控；全 realm 统一限流。
 * 发送端与验证端共用同一个 isRegistrationAllowed 判据（REV-ARCH-06 回归）。
 */

function createFakeDataSource() {
  const manager = { query: vi.fn(async () => []) }
  const queryRunner = {
    manager,
    isTransactionActive: true,
    connect: vi.fn(async () => undefined),
    startTransaction: vi.fn(async () => undefined),
    commitTransaction: vi.fn(async () => undefined),
    rollbackTransaction: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    query: vi.fn(async () => []),
  }

  return { dataSource: { createQueryRunner: vi.fn(() => queryRunner) }, manager }
}

function makeService(options: {
  identity: unknown
  signup: boolean
  adminSignup?: boolean
  policyStatus?: boolean
  policyReadFailed?: boolean
}) {
  const otpShared = { sendVerifyCode: vi.fn(async () => true) }
  const settingService = {
    getNewUserSignup: vi.fn(async () => options.signup),
    getAdminSignupEnabled: vi.fn(async () => options.adminSignup ?? false),
    getDailyLimit: vi.fn(async () => 0),
  }
  const identityShared = {
    normalizeLoginValue: vi.fn((_type: string, value: string) => value.trim().toLowerCase()),
    generateLoginValueHashes: vi.fn(() => ({ canonicalHash: 'hash' })),
    findLoginIdentity: vi.fn(async () =>
      options.identity === null
        ? null
        : {
            identity: options.identity,
            normalized: 'a@b.c',
            canonicalHash: 'hash',
            matched: 'canonical' as const,
          },
    ),
    createLoginIdentityIfAbsent: vi.fn(async () => true),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => ({ userId: 'user-1', realm: 'admin' })),
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => ({
      userId: 'user-new',
      realm: 'admin',
    })),
  }
  const userRepo = { findUserByUserId: vi.fn(async () => null) }
  const welcomeService = { sendWelcomeByType: vi.fn(async () => undefined) }
  const otpAbuse = {
    assertSendAllowed: vi.fn(async () => undefined),
    consumeDailyBudget: vi.fn(async () => undefined),
  }
  const resolveWithMeta = vi.fn(async () => ({
    policy: { status: options.policyStatus ?? true },
    readFailed: options.policyReadFailed ?? false,
    source: 'default' as const,
    version: 0,
  }))
  const authPolicyService = new AuthPolicyService(undefined, {
    resolveWithMeta,
  } as never)
  const fake = createFakeDataSource()

  const service = new OtpService(
    fake.dataSource as never,
    userShared as never,
    userRepo as never,
    identityShared as never,
    welcomeService as never,
    settingService as never,
    {} as never,
    otpShared as never,
    authPolicyService,
    otpAbuse as never,
  )

  return {
    service,
    otpShared,
    settingService,
    identityShared,
    otpAbuse,
    userShared,
    resolveWithMeta,
  }
}

const usableIdentity = { id: 'identity-1', userId: 'user-1', status: true, verified: true }

describe('otpService.sendVerifyCode：发送前注册校验', () => {
  it('身份存在且可用 → 照常发码（发送前不判断 verified 语义）', async () => {
    const mocks = makeService({ identity: usableIdentity, signup: false })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')
    expect(mocks.settingService.getNewUserSignup).not.toHaveBeenCalled()
  })

  it('身份被禁用（status=false）→ 静默 no-op，不发码（BE-06）', async () => {
    const mocks = makeService({
      identity: { ...usableIdentity, status: false },
      signup: true,
    })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    expect(mocks.otpAbuse.consumeDailyBudget).not.toHaveBeenCalled()
  })

  it('身份不存在且 newUserSignup=false → 静默 no-op（返回 true、不发码、不扣日预算）', async () => {
    const mocks = makeService({ identity: null, signup: false })

    await expect(mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    expect(mocks.identityShared.findLoginIdentity).toHaveBeenCalledWith('emailAddress', 'a@b.c')
    expect(mocks.otpAbuse.consumeDailyBudget).not.toHaveBeenCalled()
  })

  it('app 载体（miniapp）身份不存在但允许注册 → 照常发码（新用户首次登录）', async () => {
    const mocks = makeService({ identity: null, signup: true })

    await expect(
      mocks.service.sendVerifyCode('sms', '13800000000', 'zh_CN', {
        clientContext: { clientType: 'miniapp', isBrowser: false, declared: true },
      }),
    ).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('sms', '13800000000', 'zh_CN')
    expect(mocks.otpAbuse.consumeDailyBudget).toHaveBeenCalledWith('sms')
  })

  it('admin 载体：newUserSignup=1 但未显式 adminSignup → 静默 no-op（不能自报 admin-web 切域注册）', async () => {
    const mocks = makeService({ identity: null, signup: true, adminSignup: false })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: { clientType: 'admin-web', isBrowser: true, declared: true },
      }),
    ).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    expect(mocks.otpAbuse.consumeDailyBudget).not.toHaveBeenCalled()
  })

  it('admin 载体：显式 adminSignup=true → 允许发码（但仍先过统一限流）', async () => {
    const mocks = makeService({ identity: null, signup: true, adminSignup: true })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: { clientType: 'admin-web', isBrowser: true, declared: true },
      }),
    ).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')
    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ realm: 'admin' }),
    )
  })

  it('app / admin 上下文都会调用多维限流（不能靠声明 admin-web 跳过）', async () => {
    const mocks = makeService({ identity: usableIdentity, signup: true })

    await mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
      clientContext: { clientType: 'miniapp', isBrowser: false, declared: true },
      ip: '203.0.113.9',
      deviceId: 'd1_0123456789abcdef0123456789abcdef',
    })

    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'email',
        canonicalIdentifier: 'a@b.c',
        realm: 'app',
        ip: '203.0.113.9',
      }),
    )

    await mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
      clientContext: { clientType: 'admin-web', isBrowser: true, declared: false },
    })

    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenLastCalledWith(
      expect.objectContaining({ realm: 'admin' }),
    )
    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenCalledTimes(2)
  })
})

describe('otpService 注册判据：send / verify 共用同一谓词（REV-ARCH-06 / REV-SEC-01）', () => {
  const ADMIN_CONTEXT = { clientType: 'admin-web', isBrowser: true, declared: true } as const

  it('adminSignup=1 + 策略读取失败：send 静默不发码，verify 同样拒绝注册（40108）', async () => {
    const mocks = makeService({
      identity: null,
      signup: true,
      adminSignup: true,
      policyReadFailed: true,
    })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: ADMIN_CONTEXT,
      }),
    ).resolves.toBe(true)
    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    expect(mocks.otpAbuse.consumeDailyBudget).not.toHaveBeenCalled()

    await expect(
      mocks.service.validateIdentity(
        'email',
        'a@b.c',
        'zh_CN',
        'd1_0123456789abcdef0123456789abcdef',
        'admin-web',
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
    expect(mocks.resolveWithMeta).toHaveBeenCalledWith('admin', 'admin-web')
  })

  it('adminSignup=1 + 策略启用：send 发码，verify 建 admin 域账号（两侧判据一致）', async () => {
    const mocks = makeService({
      identity: null,
      signup: true,
      adminSignup: true,
    })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: ADMIN_CONTEXT,
      }),
    ).resolves.toBe(true)
    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')

    await expect(
      mocks.service.validateIdentity(
        'email',
        'a@b.c',
        'zh_CN',
        'd1_0123456789abcdef0123456789abcdef',
        'admin-web',
      ),
    ).resolves.toMatchObject({ userId: 'user-new', realm: 'admin' })
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).toHaveBeenCalledWith(
      { realm: 'admin' },
      'd1_0123456789abcdef0123456789abcdef',
      expect.anything(),
      'admin-web',
    )
  })

  it('adminSignup 未开启：send 与 verify 均拒绝新建 admin 账号', async () => {
    const mocks = makeService({
      identity: null,
      signup: true,
      adminSignup: false,
    })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: ADMIN_CONTEXT,
      }),
    ).resolves.toBe(true)
    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()

    await expect(
      mocks.service.validateIdentity(
        'email',
        'a@b.c',
        'zh_CN',
        'd1_0123456789abcdef0123456789abcdef',
        'admin-web',
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)
    expect(mocks.resolveWithMeta).not.toHaveBeenCalled()
  })
})
