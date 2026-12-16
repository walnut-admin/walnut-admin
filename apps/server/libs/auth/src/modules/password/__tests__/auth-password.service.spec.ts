import type { EntityManager } from 'typeorm'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import {
  AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS,
  AUTH_REAUTH_TICKET_TTL_SECONDS,
  AuthPasswordService,
} from '../auth-password.service'

/**
 * 口令再认证票据与忘记口令编排的单测。
 * 覆盖四个安全判据：
 * - ticket 只以 SHA-256 落缓存，且 start 不消费 / finish 原子消费（第二次必失败）；
 * - 旧口令证明的用户必须与 AT 用户一致（防「用 A 的口令给 B 发票」）；
 * - 忘记口令的发送前状态校验（未知/停用账号静默 no-op，不发码）；
 * - 重置 finish 必须同时写口令与全端下线（security-policy + updatePass）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SESSION_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const EM = { marker: 'em' } as unknown as EntityManager

function makeCache() {
  const store = new Map<string, unknown>()

  return {
    store,
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value)
    }),
    get: vi.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
    take: vi.fn(async (key: string) => {
      if (!store.has(key)) return null
      const value = store.get(key)
      store.delete(key)
      return value
    }),
    del: vi.fn(async (key: string) => {
      const existed = store.has(key)
      store.delete(key)
      return existed ? true : null
    }),
  }
}

function makeService(
  options: { userStatus?: boolean; passwordOk?: boolean; userRealm?: 'admin' | 'app' } = {},
) {
  const cache = makeCache()

  const opaqueCore = {
    startLogin: vi.fn(async () => 'login-response'),
    startRegister: vi.fn(async () => 'registration-response'),
    verifyLoginProof: vi.fn(async () => ({ userId: USER_ID })),
    finishChangePassword: vi.fn(async () => true),
  }

  const signout = { doSignout: vi.fn(async () => undefined) }

  const userRepo = {
    findUserByUserId: vi.fn(async () => ({
      id: USER_ID,
      userName: 'spec',
      status: options.userStatus ?? true,
      realm: options.userRealm ?? 'admin',
    })),
  }

  const identityRepo = {
    findByUserIdTypeAndPurpose: vi.fn(async () => ({
      id: 'identity-1',
      userId: USER_ID,
      type: 'emailAddress',
      purpose: 'login',
      verified: true,
      status: true,
    })),
    getValueByUserIdTypeAndPurpose: vi.fn(async () => 'encrypted-value'),
  }

  const identityShared = {
    normalizeLoginValue: vi.fn((_type: string, value: string) => value.trim().toLowerCase()),
    findLoginIdentity: vi.fn(
      async (
        _type: string,
        value: string,
      ): Promise<{
        identity: {
          id: string
          userId: string
          type: string
          purpose: string
          verified: boolean
          status: boolean
        }
        normalized: string
        canonicalHash: string
        matched: 'canonical' | 'alias' | 'legacy'
      } | null> => ({
        identity: {
          id: 'identity-1',
          userId: USER_ID,
          type: 'emailAddress',
          purpose: 'login',
          verified: true,
          status: true,
        },
        normalized: value.trim().toLowerCase(),
        canonicalHash: `hash:${value.trim().toLowerCase()}`,
        matched: 'canonical',
      }),
    ),
    decryptValue: vi.fn(() => 'spec@example.com'),
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
    prepareIdentityValue: vi.fn((type: string, value: string) => ({
      value: `enc:${value}`,
      valueHash: `hash:${value}`,
      maskedValue: `mask:${type}`,
    })),
  }

  const otpShared = {
    sendVerifyCode: vi.fn(async () => true),
    verifyCode: vi.fn(async () => options.passwordOk ?? true),
  }

  const loginAttemptGuard = {
    assertIdentifierNotLocked: vi.fn(async () => undefined),
    clearIdentifierFailures: vi.fn(async () => undefined),
  }

  const service = new AuthPasswordService(
    cache as never,
    opaqueCore as never,
    signout as never,
    userRepo as never,
    identityRepo as never,
    identityShared as never,
    otpShared as never,
    loginAttemptGuard,
  )

  return {
    service,
    cache,
    opaqueCore,
    signout,
    userRepo,
    identityRepo,
    identityShared,
    otpShared,
    loginAttemptGuard,
  }
}

describe('authPasswordService：MFA_ENROLL 操作绑定（P1-1）', () => {
  it('未绑定票首次 assert 迁移到 mfa-enroll，consume 后可验一次、二次 40103', async () => {
    const { service } = makeService()
    const { reauthToken } = await service.issueReauthTicket(USER_ID, DEVICE_ID, SESSION_ID)

    await expect(
      service.assertEnrollTicket(USER_ID, DEVICE_ID, SESSION_ID, reauthToken),
    ).resolves.toBeUndefined()

    await expect(
      service.consumeEnrollTicket(USER_ID, DEVICE_ID, SESSION_ID, reauthToken),
    ).resolves.toBeUndefined()

    await expect(
      service.consumeEnrollTicket(USER_ID, DEVICE_ID, SESSION_ID, reauthToken),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
  })

  it('register 票不能在 MFA 绑定腿上消费（操作值隔离）', async () => {
    const { service } = makeService()
    const { reauthToken } = await service.issueReauthTicket(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      'register',
    )

    await expect(
      service.assertEnrollTicket(USER_ID, DEVICE_ID, SESSION_ID, reauthToken),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
  })
})

describe('authPasswordService：再认证成功清零 identifier 失败计数（S3-3）', () => {
  it('旧口令 finishReauth 成功 → clearIdentifierFailures(userName)', async () => {
    const mocks = makeService()

    await mocks.service.finishReauth(
      USER_ID,
      'spec',
      'finish-request',
      DEVICE_ID,
      SESSION_ID,
      undefined,
      EM,
    )

    expect(mocks.loginAttemptGuard.clearIdentifierFailures).toHaveBeenCalledWith('spec')
  })

  it('otp verifyReauthOtp 成功 → 按 userId 解析 userName 后清零', async () => {
    const mocks = makeService()

    await mocks.service.verifyReauthOtp(
      USER_ID,
      'email',
      '123456',
      DEVICE_ID,
      SESSION_ID,
      undefined,
    )

    expect(mocks.loginAttemptGuard.clearIdentifierFailures).toHaveBeenCalledWith('spec')
  })
})

describe('authPasswordService：再认证票据', () => {
  it('issue 只把 SHA-256 落缓存（明文不出现），start 校验不消费、finish 消费后二次必失败', async () => {
    const mocks = makeService()

    const { reauthToken, expiresIn } = await mocks.service.issueReauthTicket(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      'change-password',
    )
    expect(expiresIn).toBe(AUTH_REAUTH_TICKET_TTL_SECONDS)

    // 缓存键里是哈希，不是明文 token；并且绑定 user + device + sid + operation
    const keys = [...mocks.cache.store.keys()]
    expect(keys).toHaveLength(1)
    expect(keys[0]).not.toContain(reauthToken)
    expect(keys[0]).toContain(USER_ID)
    expect(keys[0]).toContain(DEVICE_ID)
    expect(keys[0]).toContain(SESSION_ID)
    expect(keys[0]).toContain('change-password')

    // start 只验不消费（可重复）
    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).resolves.toBeUndefined()
    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).resolves.toBeUndefined()

    // finish 原子消费；第二次拿不到
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).resolves.toBeUndefined()
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
  })

  it('错误 token / 其他设备 / 其他用户都拒绝', async () => {
    const mocks = makeService()
    const { reauthToken } = await mocks.service.issueReauthTicket(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      'change-password',
    )

    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        'not-the-token',
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        'd1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.consumeReauthTicket(
        '22222222-2222-4222-8222-222222222222',
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    // 失败的消费没有删掉原票
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).resolves.toBeUndefined()
  })

  it('ticket 绑定 sid：同设备另一会话不能使用（会话 A 签票、会话 B 消费 → 40103）', async () => {
    const mocks = makeService()
    const { reauthToken } = await mocks.service.issueReauthTicket(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      'change-password',
    )

    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        DEVICE_ID,
        'other-session',
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        'other-session',
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    // A 的票仍在（B 的失败不消费）
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).resolves.toBeUndefined()
  })

  it('ticket 绑定操作：register 票不能用于 change-password（start/finish 都拒绝，且不烧票）', async () => {
    const mocks = makeService()
    const { reauthToken } = await mocks.service.issueReauthTicket(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      'register',
    )

    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    // 反向：change-password 票不能用于 register
    const other = makeService()
    const issued = await other.service.issueReauthTicket(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      'change-password',
    )
    await expect(
      other.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'register',
        issued.reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    // 正确操作仍然可用（不因错误尝试被烧毁）
    await expect(
      mocks.service.consumeReauthTicket(USER_ID, DEVICE_ID, SESSION_ID, 'register', reauthToken),
    ).resolves.toBeUndefined()
  })

  it('issue 未声明操作：首次 start 校验时绑定，之后换操作 → 拒绝', async () => {
    const mocks = makeService()
    const { reauthToken } = await mocks.service.issueReauthTicket(USER_ID, DEVICE_ID, SESSION_ID)

    await expect(
      mocks.service.assertReauthTicket(USER_ID, DEVICE_ID, SESSION_ID, 'register', reauthToken),
    ).resolves.toBeUndefined()

    await expect(
      mocks.service.assertReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.consumeReauthTicket(
        USER_ID,
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    // 首次绑定的操作照常消费
    await expect(
      mocks.service.consumeReauthTicket(USER_ID, DEVICE_ID, SESSION_ID, 'register', reauthToken),
    ).resolves.toBeUndefined()
  })

  it('旧口令证明的用户必须与 AT 用户一致（防用 A 的口令给 B 发票）', async () => {
    const mocks = makeService()
    mocks.opaqueCore.verifyLoginProof.mockResolvedValueOnce({
      userId: '22222222-2222-4222-8222-222222222222',
    })

    await expect(
      mocks.service.finishReauth(
        USER_ID,
        'spec',
        'finish',
        DEVICE_ID,
        SESSION_ID,
        'change-password',
        EM,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    expect(mocks.cache.store.size).toBe(0)
  })

  it('再认证 OTP：身份不存在 → 40000 且不发码；对码 → 发放 ticket', async () => {
    const mocks = makeService()
    mocks.identityRepo.findByUserIdTypeAndPurpose.mockResolvedValueOnce(null as never)

    await expect(mocks.service.sendReauthOtp(USER_ID, 'email', 'zh_CN')).rejects.toThrow(
      WalnutAdminExceptionBadRequest,
    )
    expect(mocks.otpShared.sendVerifyCode).not.toHaveBeenCalled()

    const noIdentity = makeService()
    noIdentity.identityRepo.findByUserIdTypeAndPurpose.mockResolvedValueOnce(null as never)
    await expect(
      noIdentity.service.verifyReauthOtp(
        USER_ID,
        'email',
        '123456',
        DEVICE_ID,
        SESSION_ID,
        'change-password',
      ),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)

    const ok = makeService()
    const ticket = await ok.service.verifyReauthOtp(
      USER_ID,
      'email',
      '123456',
      DEVICE_ID,
      SESSION_ID,
      'change-password',
    )
    expect(ticket.reauthToken).toMatch(/^[0-9a-f]{64}$/)
    expect(ok.otpShared.verifyCode).toHaveBeenCalledWith(
      'email',
      'spec@example.com',
      '123456',
      USER_ID,
      'reauth',
    )
  })

  it('再认证 OTP 错码 → 40000 verifyCodeError，不发票', async () => {
    const mocks = makeService({ passwordOk: false })

    await expect(
      mocks.service.verifyReauthOtp(
        USER_ID,
        'email',
        '000000',
        DEVICE_ID,
        SESSION_ID,
        'change-password',
      ),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)

    expect(mocks.cache.store.size).toBe(0)
  })
})

describe('authPasswordService：忘记口令', () => {
  it('be-12：标识按登录同源规范化（大小写/空格）匹配 identity，发码与缓存键都用规范化值', async () => {
    const mocks = makeService()

    await expect(mocks.service.sendResetCode('email', '  A@B.C  ', 'zh_CN')).resolves.toBe(true)

    expect(mocks.identityShared.normalizeLoginValue).toHaveBeenCalledWith(
      'emailAddress',
      '  A@B.C  ',
    )
    expect(mocks.identityShared.findLoginIdentity).toHaveBeenCalledWith(
      'emailAddress',
      'a@b.c',
      undefined,
    )
    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith(
      'email',
      'a@b.c',
      'zh_CN',
      USER_ID,
      'password-reset',
    )
  })

  it('be-12：start 用规范化值验码并把规范化标识写入 reset 票', async () => {
    const mocks = makeService()

    const result = await mocks.service.startReset(
      'email',
      '  A@B.C  ',
      '123456',
      'registration-request',
    )

    expect(mocks.otpShared.verifyCode).toHaveBeenCalledWith(
      'email',
      'a@b.c',
      '123456',
      USER_ID,
      'password-reset',
    )
    const [key] = [...mocks.cache.store.keys()] as [string]
    expect(mocks.cache.store.get(key)).toMatchObject({
      userId: USER_ID,
      identifier: 'a@b.c',
      type: 'email',
    })
    expect(result.resetToken).toMatch(/^[0-9a-f]{64}$/)
  })

  it('be-12 / be-06：legacy hash 命中可重置；身份禁用或未验证 → 静默失败', async () => {
    const legacy = makeService()
    legacy.identityShared.findLoginIdentity.mockResolvedValueOnce({
      identity: {
        id: 'identity-1',
        userId: USER_ID,
        type: 'emailAddress',
        purpose: 'login',
        verified: true,
        status: true,
      },
      normalized: 'a@b.c',
      canonicalHash: 'hash:a@b.c',
      matched: 'legacy',
    })
    await expect(legacy.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(legacy.otpShared.sendVerifyCode).toHaveBeenCalledOnce()

    for (const patch of [
      { status: false, verified: true },
      { status: true, verified: false },
    ]) {
      const blocked = makeService()
      blocked.identityShared.findLoginIdentity.mockResolvedValueOnce({
        identity: {
          id: 'identity-1',
          userId: USER_ID,
          type: 'emailAddress',
          purpose: 'login',
          ...patch,
        },
        normalized: 'a@b.c',
        canonicalHash: 'hash:a@b.c',
        matched: 'canonical',
      })
      await expect(blocked.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
      expect(blocked.otpShared.sendVerifyCode).not.toHaveBeenCalled()
    }
  })

  it('send：身份不存在 / 账号停用 → 静默 true 且不发码（不暴露枚举信号）', async () => {
    const missing = makeService()
    missing.identityShared.findLoginIdentity.mockResolvedValueOnce(null)
    await expect(missing.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(missing.otpShared.sendVerifyCode).not.toHaveBeenCalled()

    const disabled = makeService({ userStatus: false })
    await expect(disabled.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(disabled.otpShared.sendVerifyCode).not.toHaveBeenCalled()
  })

  it('app realm 账号：send 正常发码，start 正常返回 registrationResponse + resetToken', async () => {
    const appRealm = makeService({ userRealm: 'app' })

    await expect(appRealm.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(appRealm.otpShared.sendVerifyCode).toHaveBeenCalledWith(
      'email',
      'a@b.c',
      'zh_CN',
      USER_ID,
      'password-reset',
    )

    const result = await appRealm.service.startReset(
      'email',
      'a@b.c',
      '123456',
      'registration-request',
    )
    expect(result.userName).toBe('spec')
    expect(appRealm.opaqueCore.startRegister).toHaveBeenCalledWith('spec', 'registration-request')
  })

  it('finish：票对应账号是 app realm → 同样完成重置（写 opaque-v1 / 全端下线）', async () => {
    const mocks = makeService()
    const { resetToken } = await mocks.service.startReset(
      'email',
      'a@b.c',
      '123456',
      'registration-request',
    )

    // 签发后账号域为 app（与 admin 同一 finish 路径）
    mocks.userRepo.findUserByUserId.mockResolvedValueOnce({
      id: USER_ID,
      userName: 'spec',
      status: true,
      realm: 'app',
    })

    await expect(mocks.service.finishReset(resetToken, 'registration-record', EM)).resolves.toBe(
      true,
    )

    expect(mocks.opaqueCore.finishChangePassword).toHaveBeenCalledWith(
      USER_ID,
      'registration-record',
      EM,
    )
    expect(mocks.signout.doSignout).toHaveBeenCalledWith(
      USER_ID,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      EM,
    )
  })

  it('send：可用账号 → 以 password-reset purpose + userId 作用域发码', async () => {
    const mocks = makeService()

    await expect(mocks.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(mocks.otpShared.sendVerifyCode).toHaveBeenCalledWith(
      'email',
      'a@b.c',
      'zh_CN',
      USER_ID,
      'password-reset',
    )
  })

  it('start：未知身份 / 错码统一 40000（与 verifyCodeError 同码）', async () => {
    const missing = makeService()
    missing.identityShared.findLoginIdentity.mockResolvedValueOnce(null)
    await expect(
      missing.service.startReset('email', 'a@b.c', '123456', 'registration-request'),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)

    const wrongCode = makeService({ passwordOk: false })
    await expect(
      wrongCode.service.startReset('email', 'a@b.c', '000000', 'registration-request'),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)

    expect(wrongCode.opaqueCore.startRegister).not.toHaveBeenCalled()
  })

  it('start：对码 → 返回 registrationResponse + resetToken + userName（供 OPAQUE 客户端）', async () => {
    const mocks = makeService()

    const result = await mocks.service.startReset(
      'email',
      'a@b.c',
      '123456',
      'registration-request',
    )

    expect(result.start).toBe('registration-response')
    expect(result.userName).toBe('spec')
    expect(result.resetToken).toMatch(/^[0-9a-f]{64}$/)
    expect(result.expiresIn).toBe(AUTH_PASSWORD_RESET_TOKEN_TTL_SECONDS)
    expect(mocks.opaqueCore.startRegister).toHaveBeenCalledWith('spec', 'registration-request')

    // reset token 同样只以哈希落缓存；值是重置载荷（不含 userName —— finish 按 userId 定位）
    const [key] = [...mocks.cache.store.keys()] as [string]
    expect(key).not.toContain(result.resetToken)
    expect(mocks.cache.store.get(key)).toMatchObject({
      userId: USER_ID,
      identifier: 'a@b.c',
      type: 'email',
    })
  })

  it('finish：消费 resetToken → 写口令 + 全端下线（security-policy/updatePass），二次消费失败', async () => {
    const mocks = makeService()
    const { resetToken } = await mocks.service.startReset(
      'email',
      'a@b.c',
      '123456',
      'registration-request',
    )

    await expect(mocks.service.finishReset(resetToken, 'registration-record', EM)).resolves.toBe(
      true,
    )

    expect(mocks.opaqueCore.finishChangePassword).toHaveBeenCalledWith(
      USER_ID,
      'registration-record',
      EM,
    )
    expect(mocks.signout.doSignout).toHaveBeenCalledWith(
      USER_ID,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      EM,
    )

    await expect(mocks.service.finishReset(resetToken, 'registration-record', EM)).rejects.toThrow(
      WalnutAdminExceptionInvalidCredential,
    )
  })

  it('reset-01：重新签发会作废旧票（一人一票），成功消费后旧票不可重放', async () => {
    const mocks = makeService()

    const first = await mocks.service.startReset('email', 'a@b.c', '123456', 'registration-request')
    const second = await mocks.service.startReset(
      'email',
      'a@b.c',
      '123456',
      'registration-request',
    )

    // 第二枚签发时，第一枚的 token 键已被清理（索引 GETDEL + 逐键删除）
    await expect(mocks.service.finishReset(first.resetToken, 'record-1', EM)).rejects.toThrow(
      WalnutAdminExceptionInvalidCredential,
    )

    // 只有最新一枚可用；成功后被消费且索引清空
    await expect(mocks.service.finishReset(second.resetToken, 'record-2', EM)).resolves.toBe(true)
    expect(mocks.opaqueCore.finishChangePassword).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'record-2',
      EM,
    )
    expect([...mocks.cache.store.keys()]).toEqual([])

    // 旧票（以及刚被消费的票）都不可重放
    await expect(mocks.service.finishReset(first.resetToken, 'record-3', EM)).rejects.toThrow(
      WalnutAdminExceptionInvalidCredential,
    )
    await expect(mocks.service.finishReset(second.resetToken, 'record-3', EM)).rejects.toThrow(
      WalnutAdminExceptionInvalidCredential,
    )
  })

  it('finish：账号在重置窗口内被停用 → 40103，不写口令、不下线', async () => {
    const mocks = makeService()
    const { resetToken } = await mocks.service.startReset(
      'email',
      'a@b.c',
      '123456',
      'registration-request',
    )

    // start 之后账号被停用（窗口内状态变化）
    mocks.userRepo.findUserByUserId.mockResolvedValueOnce({
      id: USER_ID,
      userName: 'spec',
      status: false,
      realm: 'admin',
    })

    await expect(mocks.service.finishReset(resetToken, 'registration-record', EM)).rejects.toThrow(
      WalnutAdminExceptionInvalidCredential,
    )

    expect(mocks.opaqueCore.finishChangePassword).not.toHaveBeenCalled()
    expect(mocks.signout.doSignout).not.toHaveBeenCalled()
  })
})
