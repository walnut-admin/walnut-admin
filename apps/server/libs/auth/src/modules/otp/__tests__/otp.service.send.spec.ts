import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionSignupBanned,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { OtpService } from '../otp.service'

/**
 * OTP 注册决策：
 * - 共享登录入口只注册 app 账号（REGISTRATION_POLICY）；adminSignup 不再创建 admin；
 * - 未知标识受 newUserSignup + (app, clientType) 端策略门控；
 * - 策略读取失败 fail-closed 40122；全 realm 统一限流（realm 仅审计元数据 = app）。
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
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(
      async (payload: { realm?: string }) => ({
        userId: 'user-new',
        realm: payload?.realm ?? 'app',
      }),
    ),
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
const DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'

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

  it('p0：admin-web 新账号允许注册 app（adminSignup 不参与建 admin；策略启用时发码）', async () => {
    const mocks = makeService({ identity: null, signup: true, adminSignup: false })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: { clientType: 'admin-web', isBrowser: true, declared: true },
      }),
    ).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')
    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ realm: 'app' }),
    )
  })

  it('p0：(app, admin-web) 策略行停用（占位行）→ send 仍发码（不枚举），verify 由注册决策 40122', async () => {
    const mocks = makeService({ identity: null, signup: true, policyStatus: false })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: { clientType: 'admin-web', isBrowser: true, declared: true },
      }),
    ).resolves.toBe(true)

    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')
    expect(mocks.otpAbuse.consumeDailyBudget).toHaveBeenCalledWith('email')
  })

  it('app / admin 上下文都会调用多维限流（不能靠声明 admin-web 跳过），realm 元数据恒 app', async () => {
    const mocks = makeService({ identity: usableIdentity, signup: true })

    await mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
      clientContext: { clientType: 'miniapp', isBrowser: false, declared: true },
      ip: '203.0.113.9',
      deviceId: DEVICE_ID,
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
      expect.objectContaining({ realm: 'app' }),
    )
    expect(mocks.otpAbuse.assertSendAllowed).toHaveBeenCalledTimes(2)
  })
})

describe('otpService 注册判据：send / verify 共用同一 resolver 决策', () => {
  const ADMIN_CONTEXT = { clientType: 'admin-web', isBrowser: true, declared: true } as const

  it('策略读取失败：verify 40122（ClientNotAllowed，fail-closed）；send 仍按通道开关', async () => {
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
    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')

    await expect(
      mocks.service.validateIdentity('email', 'a@b.c', 'zh_CN', DEVICE_ID, 'admin-web'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
    expect(mocks.resolveWithMeta).toHaveBeenCalledWith('app', 'admin-web')
  })

  it('策略启用：即使 adminSignup=1，verify 也只建 app 域账号（不自动建 admin）', async () => {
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
      mocks.service.validateIdentity('email', 'a@b.c', 'zh_CN', DEVICE_ID, 'admin-web'),
    ).resolves.toMatchObject({ userId: 'user-new', realm: 'app' })
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).toHaveBeenCalledWith({ realm: 'app' }, DEVICE_ID, expect.anything(), 'admin-web')
  })

  it('(app, admin-web) 策略停用：verify 40122（端策略关闭），即使 adminSignup=1', async () => {
    const mocks = makeService({
      identity: null,
      signup: true,
      adminSignup: true,
      policyStatus: false,
    })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: ADMIN_CONTEXT,
      }),
    ).resolves.toBe(true)
    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith('email', 'a@b.c', 'zh_CN')

    await expect(
      mocks.service.validateIdentity('email', 'a@b.c', 'zh_CN', DEVICE_ID, 'admin-web'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionClientNotAllowed)
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
  })

  it('newUserSignup=0：send / verify 均拒绝新建账号（40108）', async () => {
    const mocks = makeService({ identity: null, signup: false })

    await expect(
      mocks.service.sendVerifyCode('email', 'a@b.c', 'zh_CN', {
        clientContext: ADMIN_CONTEXT,
      }),
    ).resolves.toBe(true)
    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()

    await expect(
      mocks.service.validateIdentity('email', 'a@b.c', 'zh_CN', DEVICE_ID, 'mobile-app'),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)
  })
})
