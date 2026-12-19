import type {
  AuthAuditService,
  AuthCookieService,
  AuthOpaqueCoreService,
  AuthPasswordService,
  AuthSignoutService,
} from '@walnut-server/auth'
import type { WalnutTxContext } from '@walnut-server/db'
import type { SysLogAuthSharedService } from '@walnut-server/system'
import { WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * 再认证审计（round3）：旧口令 / OTP 再认证成功与失败都发 `reauth_verify`，
 * 字段含 userId/realm/clientType/deviceId/sessionId/reason/factor；不含口令、验证码、
 * 票据原文或错误详情。此前错误密码只留异常日志，没有 AuthAudit。
 */

const USER = {
  userId: '00000000-0000-4000-8000-000000000001',
  userName: 'spec-user',
  realm: 'admin',
  ct: 'admin-web',
  sid: 'sid-1',
} as IWalnutAdminAccessTokenPayload
const DEVICE_ID = `d1_${'a'.repeat(32)}`
const TX_CONTEXT = { em: { marker: 'entity-manager' } } as unknown as WalnutTxContext

function makeController() {
  const authAuditService = { emit: vi.fn() }
  const finishReauth = vi.fn(async () => ({
    reauthToken: 'reauth-ticket-secret',
    expiresIn: 300,
  }))
  const verifyReauthOtp = vi.fn(async () => ({
    reauthToken: 'reauth-ticket-secret',
    expiresIn: 300,
  }))
  const controller = new AuthOpaqueUserController(
    { setRTJtiCookie: vi.fn() } as unknown as AuthCookieService,
    {} as AuthOpaqueCoreService,
    { finishReauth, verifyReauthOtp } as unknown as AuthPasswordService,
    {} as AuthSignoutService,
    {} as SysLogAuthSharedService,
    undefined,
    authAuditService as unknown as AuthAuditService,
  )
  return { controller, authAuditService, finishReauth, verifyReauthOtp }
}

describe('reauth_verify 审计：旧口令 / OTP 再认证', () => {
  it('reauth/finish 成功 → success（reason=opaque-reauth, factor=password），不记录票据原文', async () => {
    const { controller, authAuditService } = makeController()

    const res = await controller.reauthFinish(USER, DEVICE_ID, TX_CONTEXT, {
      finish: 'opaque-finish-payload',
    })

    expect(res).toMatchObject({ reauthToken: 'reauth-ticket-secret' })
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith({
      type: WalnutAdminAuthAuditEvent.REAUTH_VERIFY,
      outcome: 'success',
      userId: USER.userId,
      realm: 'admin',
      clientType: 'admin-web',
      deviceId: DEVICE_ID,
      sessionId: 'sid-1',
      reason: 'opaque-reauth',
      factor: 'password',
      meta: { factor: 'password' },
    })
    const serialized = JSON.stringify(authAuditService.emit.mock.calls)
    expect(serialized).not.toContain('opaque-finish-payload')
    expect(serialized).not.toContain('reauth-ticket-secret')
  })

  it('reauth/finish 旧口令错误 → failure 且原样抛出；不记录口令/票据', async () => {
    const { controller, authAuditService, finishReauth } = makeController()
    const boom = new Error('invalid credentials')
    finishReauth.mockRejectedValueOnce(boom)

    await expect(
      controller.reauthFinish(USER, DEVICE_ID, TX_CONTEXT, {
        finish: 'wrong-password-proof',
      }),
    ).rejects.toBe(boom)

    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'reauth_verify',
        outcome: 'failure',
        userId: USER.userId,
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
        reason: 'opaque-reauth',
        factor: 'password',
      }),
    )
    const serialized = JSON.stringify(authAuditService.emit.mock.calls)
    expect(serialized).not.toContain('wrong-password-proof')
    expect(serialized).not.toContain('invalid credentials')
  })

  it('reauth/otp/verify 成功 → success（reason=otp-reauth, factor=otp），不记录验证码', async () => {
    const { controller, authAuditService } = makeController()

    await controller.reauthOtpVerify(USER, DEVICE_ID, {
      type: 'email',
      verifyCode: '123456',
    } as never)

    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'reauth_verify',
        outcome: 'success',
        reason: 'otp-reauth',
        factor: 'otp',
        deviceId: DEVICE_ID,
        sessionId: 'sid-1',
      }),
    )
    expect(JSON.stringify(authAuditService.emit.mock.calls)).not.toContain('123456')
  })

  it('reauth/otp/verify 验证码错误 → failure 且原样抛出；不记录验证码', async () => {
    const { controller, authAuditService, verifyReauthOtp } = makeController()
    const boom = new Error('verify code error')
    verifyReauthOtp.mockRejectedValueOnce(boom)

    await expect(
      controller.reauthOtpVerify(USER, DEVICE_ID, {
        type: 'sms',
        verifyCode: '654321',
      } as never),
    ).rejects.toBe(boom)

    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'reauth_verify',
        outcome: 'failure',
        reason: 'otp-reauth',
        factor: 'otp',
      }),
    )
    expect(JSON.stringify(authAuditService.emit.mock.calls)).not.toContain('654321')
  })
})
