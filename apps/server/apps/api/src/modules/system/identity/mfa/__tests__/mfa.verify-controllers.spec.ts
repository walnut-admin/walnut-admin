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
  }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  return {
    controller: new SysUserMfaWebauthnController(
      userMfaWebauthnService as never,
      authCookieService as never,
    ),
    userMfaWebauthnService,
    authCookieService,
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
