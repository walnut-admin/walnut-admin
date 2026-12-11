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
 * P1-9：口令再认证票据与忘记口令编排的单测。
 *
 * 覆盖四个安全判据：
 * - ticket 只以 SHA-256 落缓存，且 start 不消费 / finish 原子消费（第二次必失败）；
 * - 旧口令证明的用户必须与 AT 用户一致（防「用 A 的口令给 B 发票」）；
 * - 忘记口令的发送前状态校验（未知/停用账号静默 no-op，不发码）；
 * - 重置 finish 必须同时写口令与全端下线（security-policy + updatePass）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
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

function makeService(options: { userStatus?: boolean; passwordOk?: boolean } = {}) {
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
    findByValueHash: vi.fn(async () => ({
      id: 'identity-1',
      userId: USER_ID,
      verified: true,
      status: true,
    })),
    getValueByUserIdTypeAndPurpose: vi.fn(async () => 'encrypted-value'),
  }

  const identityShared = {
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

  const service = new AuthPasswordService(
    cache as never,
    opaqueCore as never,
    signout as never,
    userRepo as never,
    identityRepo as never,
    identityShared as never,
    otpShared as never,
  )

  return { service, cache, opaqueCore, signout, userRepo, identityRepo, identityShared, otpShared }
}

describe('authPasswordService：再认证票据', () => {
  it('issue 只把 SHA-256 落缓存（明文不出现），start 校验不消费、finish 消费后二次必失败', async () => {
    const mocks = makeService()

    const { reauthToken, expiresIn } = await mocks.service.issueReauthTicket(USER_ID, DEVICE_ID)
    expect(expiresIn).toBe(AUTH_REAUTH_TICKET_TTL_SECONDS)

    // 缓存键里是哈希，不是明文 token
    const keys = [...mocks.cache.store.keys()]
    expect(keys).toHaveLength(1)
    expect(keys[0]).not.toContain(reauthToken)
    expect(keys[0]).toContain(USER_ID)
    expect(keys[0]).toContain(DEVICE_ID)

    // start 只验不消费（可重复）
    await expect(
      mocks.service.assertReauthTicket(USER_ID, DEVICE_ID, reauthToken),
    ).resolves.toBeUndefined()
    await expect(
      mocks.service.assertReauthTicket(USER_ID, DEVICE_ID, reauthToken),
    ).resolves.toBeUndefined()

    // finish 原子消费；第二次拿不到
    await expect(
      mocks.service.consumeReauthTicket(USER_ID, DEVICE_ID, reauthToken),
    ).resolves.toBeUndefined()
    await expect(
      mocks.service.consumeReauthTicket(USER_ID, DEVICE_ID, reauthToken),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
  })

  it('错误 token / 其他设备 / 其他用户都拒绝', async () => {
    const mocks = makeService()
    const { reauthToken } = await mocks.service.issueReauthTicket(USER_ID, DEVICE_ID)

    await expect(
      mocks.service.assertReauthTicket(USER_ID, DEVICE_ID, 'not-the-token'),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.assertReauthTicket(USER_ID, 'd1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', reauthToken),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)
    await expect(
      mocks.service.consumeReauthTicket(
        '22222222-2222-4222-8222-222222222222',
        DEVICE_ID,
        reauthToken,
      ),
    ).rejects.toThrow(WalnutAdminExceptionInvalidCredential)

    // 失败的消费没有删掉原票
    await expect(
      mocks.service.consumeReauthTicket(USER_ID, DEVICE_ID, reauthToken),
    ).resolves.toBeUndefined()
  })

  it('旧口令证明的用户必须与 AT 用户一致（防用 A 的口令给 B 发票）', async () => {
    const mocks = makeService()
    mocks.opaqueCore.verifyLoginProof.mockResolvedValueOnce({
      userId: '22222222-2222-4222-8222-222222222222',
    })

    await expect(
      mocks.service.finishReauth(USER_ID, 'spec', 'finish', DEVICE_ID, EM),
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
      noIdentity.service.verifyReauthOtp(USER_ID, 'email', '123456', DEVICE_ID),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)

    const ok = makeService()
    const ticket = await ok.service.verifyReauthOtp(USER_ID, 'email', '123456', DEVICE_ID)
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
      mocks.service.verifyReauthOtp(USER_ID, 'email', '000000', DEVICE_ID),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)

    expect(mocks.cache.store.size).toBe(0)
  })
})

describe('authPasswordService：忘记口令', () => {
  it('send：身份不存在 / 账号停用 → 静默 true 且不发码（不暴露枚举信号）', async () => {
    const missing = makeService()
    missing.identityRepo.findByValueHash.mockResolvedValueOnce(null as never)
    await expect(missing.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(missing.otpShared.sendVerifyCode).not.toHaveBeenCalled()

    const disabled = makeService({ userStatus: false })
    await expect(disabled.service.sendResetCode('email', 'a@b.c', 'zh_CN')).resolves.toBe(true)
    expect(disabled.otpShared.sendVerifyCode).not.toHaveBeenCalled()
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
    missing.identityRepo.findByValueHash.mockResolvedValueOnce(null as never)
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
    })

    await expect(mocks.service.finishReset(resetToken, 'registration-record', EM)).rejects.toThrow(
      WalnutAdminExceptionInvalidCredential,
    )

    expect(mocks.opaqueCore.finishChangePassword).not.toHaveBeenCalled()
    expect(mocks.signout.doSignout).not.toHaveBeenCalled()
  })
})
