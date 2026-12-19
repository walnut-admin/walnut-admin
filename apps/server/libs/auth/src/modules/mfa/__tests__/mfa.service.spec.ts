import type { EntityManager } from 'typeorm'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionMfaVerifyFailed } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthMfaService } from '../mfa.service'

/**
 * `POST /auth/mfa/verify` 不得再以「用户登记过 MFA 类型」当作放行判据。
 * 判据（计划 验收）：
 * 1. 只拿第一因子 AT（没有 ticket / 没有真实第二因子证明）→ **必须失败**；
 * 2. ticket 存在但用户未满足 MFA 类型要求 → 40000（账号配置不完整）；
 * 3. ticket + 类型达标 → 走 post-verification（新 AT/RT）；
 * 4. ticket 是一次性的（consume 在服务层只调用一次，由 cache 的 GETDEL 保证原子）。
 */

const EM = { marker: 'entity-manager' } as unknown as EntityManager
const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'session-1'

function makeService(options: { ticket: boolean; mfaEnabled: boolean }) {
  const consumeVerificationTicketProof = vi.fn(async () =>
    options.ticket ? { factor: 'webauthn' as const } : null,
  )
  const getIsCurrentUserMfaVerified = vi.fn(async () => options.mfaEnabled)
  const updateMfaStatus = vi.fn(async () => undefined)
  const handlePostVerification = vi.fn(async () => ({
    accessToken: 'new-access-token',
    jti: 'new-jti',
  }))

  const service = new AuthMfaService(
    { updateMfaStatus } as never,
    { getIsCurrentUserMfaVerified } as never,
    { handlePostVerification } as never,
    { consumeVerificationTicketProof } as never,
  )

  return {
    service,
    consumeVerificationTicketProof,
    getIsCurrentUserMfaVerified,
    updateMfaStatus,
    handlePostVerification,
  }
}

describe('authMfaService.verifyMfaStatus：第二因子证明', () => {
  it('rejects-first-factor-only：无 ticket → 40115，且不读 MFA 类型、不写任何状态', async () => {
    const mocks = makeService({ ticket: false, mfaEnabled: true })

    await expect(
      mocks.service.verifyMfaStatus(
        'jti-old',
        { trusted: true },
        USER_ID,
        SESSION_ID,
        DEVICE_ID,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)

    expect(mocks.consumeVerificationTicketProof).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
    )
    // 证明判据先于账号配置读取：没有证明时连「类型数」都不该被当成放行依据
    expect(mocks.getIsCurrentUserMfaVerified).not.toHaveBeenCalled()
    expect(mocks.updateMfaStatus).not.toHaveBeenCalled()
    expect(mocks.handlePostVerification).not.toHaveBeenCalled()
  })

  it('ticket 存在但 MFA 类型不足 → 40000 business.auth.mfa.verifyFail', async () => {
    const mocks = makeService({ ticket: true, mfaEnabled: false })

    await expect(
      mocks.service.verifyMfaStatus(
        'jti-old',
        { trusted: true },
        USER_ID,
        SESSION_ID,
        DEVICE_ID,
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(mocks.updateMfaStatus).not.toHaveBeenCalled()
    expect(mocks.handlePostVerification).not.toHaveBeenCalled()
  })

  it('accepts-proof-ticket：ticket + 类型达标 → 更新 mfaSetup 并轮换 AT/RT', async () => {
    const mocks = makeService({ ticket: true, mfaEnabled: true })

    const result = await mocks.service.verifyMfaStatus(
      'jti-old',
      { trusted: false },
      USER_ID,
      SESSION_ID,
      DEVICE_ID,
      EM,
    )

    expect(result).toEqual({ accessToken: 'new-access-token', jti: 'new-jti' })
    expect(mocks.updateMfaStatus).toHaveBeenCalledExactlyOnceWith(USER_ID, true, EM)
    expect(mocks.handlePostVerification).toHaveBeenCalledExactlyOnceWith(
      false,
      'jti-old',
      SESSION_ID,
      USER_ID,
      DEVICE_ID,
      EM,
      // 票据携带的因子透传给 mfa_verify 审计
      'webauthn',
    )
  })
})
