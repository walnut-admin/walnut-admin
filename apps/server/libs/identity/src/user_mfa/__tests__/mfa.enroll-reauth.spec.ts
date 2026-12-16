import type { EntityManager } from 'typeorm'
import {
  WalnutAdminExceptionInvalidCredential,
  WalnutAdminExceptionMfaVerifyFailed,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaPolicyService } from '../mfa.policy.service'
import { SysUserMfaTotpService } from '../totp/totp.service'
import { SysUserMfaWebauthnService } from '../webauthn/webauthn.service'

/**
 * Auth 内核审计（MFA 再认证）：MFA 首次绑定/换绑必须带一次性再认证 ticket。
 *
 * 攻击面：账号 `mfa_setup=true` 但启用因子归零（备用码耗尽把 totp 行 status 置 false）时，
 * 只拿第一因子 AT 的攻击者可以重新走 generate/bind 拿到 ticket，完成 MFA 绕过。
 * 判据：
 * 1) 零启用因子 + 无有效 ticket ⇒ 40103，且在读/写任何 MFA 材料之前失败；
 * 2) 有 ticket 才进入既有 verified/trusted 判据（已配置账号仍要第二因子证明）；
 * 3) start 腿只验不消费，finish 腿原子消费（与 register/change-password 同语义）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'sid-1'
const TOKEN = 'reauth-token'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

function createPolicy(
  options: {
    enabledTypeCount?: number
    verified?: boolean
    trusted?: boolean
    verifyLookup?: (userId: string, deviceId: string, sessionId?: string) => Promise<boolean | null>
    assertEnrollTicket?: () => Promise<void>
    consumeEnrollTicket?: () => Promise<void>
  } = {},
) {
  const countEnabledMfaTypesByUserId = vi.fn(async () => options.enabledTypeCount ?? 0)
  const getVerifiedCache = vi.fn(options.verifyLookup ?? (async () => options.verified ?? false))
  const getUserDeviceTrusted = vi.fn(async () => options.trusted ?? false)
  const assertEnrollTicket = vi.fn(options.assertEnrollTicket ?? (async () => undefined))
  const consumeEnrollTicket = vi.fn(options.consumeEnrollTicket ?? (async () => undefined))

  const service = new SysUserMfaPolicyService(
    { countEnabledMfaTypesByUserId } as never,
    { getUserDeviceTrusted } as never,
    { getVerifiedCache } as never,
    { assertEnrollTicket, consumeEnrollTicket },
  )

  return {
    service,
    countEnabledMfaTypesByUserId,
    getVerifiedCache,
    getUserDeviceTrusted,
    assertEnrollTicket,
    consumeEnrollTicket,
  }
}

describe('sysUserMfaPolicyService：MFA_ENROLL 再认证票据', () => {
  it('零启用因子 + 无效 ticket ⇒ 40103（第一因子 AT 不能自绑第二因子）', async () => {
    const { service, assertEnrollTicket, getVerifiedCache, getUserDeviceTrusted } = createPolicy({
      assertEnrollTicket: async () => {
        throw new WalnutAdminExceptionInvalidCredential()
      },
    })

    const error = await service
      .assertCanEnrollFactors(USER_ID, DEVICE_ID, SESSION_ID, TOKEN, 'assert', EM)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(codeOf(error)).toBe(40103)
    expect(assertEnrollTicket).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      TOKEN,
    )
    // 票据失败必须在任何 MFA 状态读之前收敛
    expect(getVerifiedCache).not.toHaveBeenCalled()
    expect(getUserDeviceTrusted).not.toHaveBeenCalled()
  })

  it('零启用因子 + 有效 ticket ⇒ firstSetup=true（允许首次开启）', async () => {
    const { service } = createPolicy({ enabledTypeCount: 0 })

    await expect(
      service.assertCanEnrollFactors(USER_ID, DEVICE_ID, SESSION_ID, TOKEN, 'assert', EM),
    ).resolves.toEqual({ firstSetup: true })
  })

  it('已配置账号 + 有效 ticket 但仍缺 verified/trusted ⇒ 40115（保留既有判据）', async () => {
    const { service } = createPolicy({
      enabledTypeCount: 1,
      verified: false,
      trusted: false,
    })

    const error = await service
      .assertCanEnrollFactors(USER_ID, DEVICE_ID, SESSION_ID, TOKEN, 'assert', EM)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(codeOf(error)).toBe(40115)
  })

  it('已配置账号 + 有效 ticket + verified ⇒ firstSetup=false（按当前会话 sid 查证明）', async () => {
    const { service, getVerifiedCache } = createPolicy({ enabledTypeCount: 1, verified: true })

    await expect(
      service.assertCanEnrollFactors(USER_ID, DEVICE_ID, SESSION_ID, TOKEN, 'assert', EM),
    ).resolves.toEqual({ firstSetup: false })
    expect(getVerifiedCache).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, SESSION_ID)
  })

  it('同设备兄弟会话已验证但当前 sid 未验证 ⇒ 40115（不继承设备级证明）', async () => {
    const sessions = new Set([`${USER_ID}:${DEVICE_ID}:sid-sibling`])
    const { service, getVerifiedCache } = createPolicy({
      enabledTypeCount: 1,
      trusted: false,
      verifyLookup: async (userId, deviceId, sid) =>
        sessions.has(`${userId}:${deviceId}:${sid ?? ''}`) ? true : null,
    })

    const error = await service
      .assertCanManageFactors(USER_ID, DEVICE_ID, SESSION_ID, EM)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(codeOf(error)).toBe(40115)
    expect(getVerifiedCache).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, SESSION_ID)
  })

  it('缺少 sid 的已配置账号：不读设备级聚合，只能靠 trusted 设备放行', async () => {
    const { service, getVerifiedCache, getUserDeviceTrusted } = createPolicy({
      enabledTypeCount: 1,
      verified: true,
      trusted: false,
    })

    await expect(service.assertCanManageFactors(USER_ID, DEVICE_ID, '', EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionMfaVerifyFailed,
    )
    expect(getVerifiedCache).not.toHaveBeenCalled()
    expect(getUserDeviceTrusted).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, EM)

    const trusted = createPolicy({ enabledTypeCount: 1, verified: false, trusted: true })
    await expect(
      trusted.service.assertCanManageFactors(USER_ID, DEVICE_ID, '', EM),
    ).resolves.toEqual({ firstSetup: false })
  })

  it('finish 腿（consume）走原子消费，不走只验不消费的 assert', async () => {
    const { service, assertEnrollTicket, consumeEnrollTicket } = createPolicy()

    await service.assertCanEnrollFactors(USER_ID, DEVICE_ID, SESSION_ID, TOKEN, 'consume', EM)

    expect(consumeEnrollTicket).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      TOKEN,
    )
    expect(assertEnrollTicket).not.toHaveBeenCalled()
  })
})

describe('tOTP / WebAuthn 首次绑定：无 ticket 时不得触达 MFA 材料', () => {
  it('tOTP generate：policy 拒绝 ⇒ 40103，且不写 TOTP secret 缓存', async () => {
    const setTotpCache = vi.fn(async () => undefined)
    const service = new SysUserMfaTotpService(
      {} as never,
      { get: () => 'spec-app' } as never,
      { setTotpCache } as never,
      {} as never,
      {} as never,
      {} as never,
      { findUserByUserId: vi.fn() } as never,
      {
        assertCanEnrollFactors: vi.fn(async () => {
          throw new WalnutAdminExceptionInvalidCredential()
        }),
      } as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )

    await expect(
      service.generateTotp(USER_ID, DEVICE_ID, { reauthToken: TOKEN, sessionId: SESSION_ID }, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(setTotpCache).not.toHaveBeenCalled()
  })

  it('tOTP bind：policy 拒绝 ⇒ 40103，且不落 totp 行', async () => {
    const createMfa = vi.fn(async () => undefined)
    const service = new SysUserMfaTotpService(
      { createMfa } as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        assertCanEnrollFactors: vi.fn(async () => {
          throw new WalnutAdminExceptionInvalidCredential()
        }),
      } as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )

    await expect(
      service.bindTotp(
        USER_ID,
        DEVICE_ID,
        { name: 'spec', code: '123456', tempTotpId: `${USER_ID},${DEVICE_ID}` },
        { reauthToken: TOKEN, sessionId: SESSION_ID },
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(createMfa).not.toHaveBeenCalled()
  })

  it('webAuthn register options：policy 拒绝 ⇒ 40103，且不生成/缓存 challenge', async () => {
    const setWebauthnCache = vi.fn(async () => undefined)
    const service = new SysUserMfaWebauthnService(
      {} as never,
      { setWebauthnCache } as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {} as never,
      {
        assertCanEnrollFactors: vi.fn(async () => {
          throw new WalnutAdminExceptionInvalidCredential()
        }),
      } as never,
      {} as never,
    )

    await expect(
      service.generateRegistrationOptions(USER_ID, DEVICE_ID, 'alice', 'phone', {
        reauthToken: TOKEN,
        sessionId: SESSION_ID,
      }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(setWebauthnCache).not.toHaveBeenCalled()
  })

  it('webAuthn register verify：policy 拒绝 ⇒ 40103，且不读 challenge / 不落凭据', async () => {
    const createMfa = vi.fn(async () => undefined)
    const service = new SysUserMfaWebauthnService(
      { createMfa } as never,
      {} as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {} as never,
      {
        assertCanEnrollFactors: vi.fn(async () => {
          throw new WalnutAdminExceptionInvalidCredential()
        }),
      } as never,
      {} as never,
    )

    await expect(
      service.verifyAndSaveRegistration(
        USER_ID,
        DEVICE_ID,
        'phone',
        { id: 'cred', rawId: 'raw', response: {}, type: 'public-key' } as never,
        { reauthToken: TOKEN, sessionId: SESSION_ID },
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)
    expect(createMfa).not.toHaveBeenCalled()
  })
})
