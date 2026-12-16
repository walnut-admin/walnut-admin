import type { WalnutTxContext } from '@walnut-server/db'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaTotpController } from '../totp.controller'
import { SysUserMfaWebauthnController } from '../webauthn.controller'

/**
 * totp / webauthn verify 的端声明合法性由 RealmGuard 统一判定（K4 删除 controller
 * 手写 40099）；两个 controller 只负责轮换 + cookie 回种。
 */

const USER = {
  userId: 'user-1',
  userName: 'spec-user',
  sid: 'sid-1',
} as IWalnutAdminAccessTokenPayload

const EM = { __em: true }

function requestWith(clientType?: string): IWalnutAdminExpressRequest {
  return {
    signedCookies: {},
    headers: clientType === undefined ? {} : { 'x-client-type': clientType },
  } as unknown as IWalnutAdminExpressRequest
}

function makeTotp(clientType = 'admin-web') {
  const userMfaTotpService = {
    verifyTotp: vi.fn(async () => ({ accessToken: 'at-totp', jti: 'jti-totp', clientType })),
  }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  return {
    controller: new SysUserMfaTotpController(
      userMfaTotpService as never,
      authCookieService as never,
    ),
    userMfaTotpService,
    authCookieService,
  }
}

function makeWebauthn(clientType = 'admin-web') {
  const userMfaWebauthnService = {
    verifyAuthentication: vi.fn(async () => ({
      accessToken: 'at-wa',
      jti: 'jti-wa',
      clientType,
    })),
    listCredentials: vi.fn(
      async () =>
        [] as Array<{
          id: string
          name: string
          deviceId: string
          credentialIdPrefix: string | null
          status: boolean
          createdAt: Date
          lastUsedAt: Date | null
        }>,
    ),
    unbindCredential: vi.fn(async () => true),
  }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  const authAuditService = { emit: vi.fn() }
  return {
    controller: new SysUserMfaWebauthnController(
      userMfaWebauthnService as never,
      authCookieService as never,
      authAuditService as never,
    ),
    userMfaWebauthnService,
    authCookieService,
    authAuditService,
  }
}

describe('totp / webauthn verify：轮换写腿', () => {
  it('totp：行值为 miniapp → service 收到原参数，响应回 body 新 jti', async () => {
    const { controller, userMfaTotpService, authCookieService } = makeTotp('miniapp')
    const req = requestWith('miniapp')
    const dto = { code: '123456', trusted: false } as never

    const res = await controller.verifyTotp(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      req,
      dto,
    )

    expect(userMfaTotpService.verifyTotp).toHaveBeenCalledExactlyOnceWith(
      'jti-old',
      'dev-1',
      USER,
      dto,
      EM,
    )
    expect(authCookieService.setRTJtiCookie).toHaveBeenCalledExactlyOnceWith(req, 'jti-totp')
    expect(res).toMatchObject({
      accessToken: 'at-totp',
      clientType: 'miniapp',
      refreshToken: 'jti-totp',
    })
  })

  it('webauthn：合法 admin-web → cookie 回种，响应体不出现 refreshToken', async () => {
    const { controller, userMfaWebauthnService, authCookieService } = makeWebauthn()
    const req = requestWith('admin-web')

    const res = await controller.verifyAuthentication(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      req,
      { trusted: false, response: {} } as never,
    )

    expect(userMfaWebauthnService.verifyAuthentication).toHaveBeenCalledOnce()
    expect(authCookieService.setRTJtiCookie).toHaveBeenCalledExactlyOnceWith(req, 'jti-wa')
    expect(res).toMatchObject({ accessToken: 'at-wa', clientType: 'admin-web' })
    expect(res.refreshToken).toBeUndefined()
  })
})

describe('webauthn list / unbind：自助管理 controller 委托与审计', () => {
  it('listCredentials：按当前 userId 查 service 并包成 DTO 列表', async () => {
    const { controller, userMfaWebauthnService } = makeWebauthn()
    userMfaWebauthnService.listCredentials.mockResolvedValueOnce([
      {
        id: 'cred-row-1',
        name: 'Passkey',
        deviceId: 'dev-1',
        credentialIdPrefix: 'abcdefgh',
        status: true,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        lastUsedAt: null,
      },
    ])

    const res = await controller.listCredentials(USER, 'dev-1', {
      em: EM,
    } as unknown as WalnutTxContext)

    expect(userMfaWebauthnService.listCredentials).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'dev-1',
      'sid-1',
      EM,
    )
    expect(res).toMatchObject({
      items: [{ id: 'cred-row-1', name: 'Passkey', credentialIdPrefix: 'abcdefgh' }],
    })
  })

  it('unbindCredential：委托 service 成功后发 MFA_CREDENTIAL_UNBIND 审计事件', async () => {
    const { controller, userMfaWebauthnService, authAuditService } = makeWebauthn()

    const res = await controller.unbindCredential(
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      'cred-row-1',
    )

    expect(res).toBe(true)
    expect(userMfaWebauthnService.unbindCredential).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'dev-1',
      'sid-1',
      'cred-row-1',
      EM,
    )
    expect(authAuditService.emit).toHaveBeenCalledExactlyOnceWith({
      type: 'mfa_credential_unbind',
      outcome: 'success',
      userId: 'user-1',
      deviceId: 'dev-1',
      sessionId: 'sid-1',
      reason: 'webauthn',
      meta: { factor: 'webauthn', credentialRowId: 'cred-row-1' },
    })
  })
})
