import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaTotpController } from '../totp.controller'
import { SysUserMfaWebauthnController } from '../webauthn.controller'

/**
 * 收口：totp / webauthn verify 的端上下文解析同样先于轮换。
 *
 * 两个 controller 单测钉「非法 clientType 在 service 调用之前失败」；HTTP 全链的
 * 40099 + RT 行不变证据见 authz-p0.api-spec（mfa-client-context-before-rotation）。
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

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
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

describe('totp / webauthn verify：P2 端上下文先于轮换', () => {
  it('totp：非法 x-client-type → 40099，service 未调用、cookie 未回种', async () => {
    const { controller, userMfaTotpService, authCookieService } = makeTotp()
    const req = requestWith('smart-fridge')

    try {
      await controller.verifyTotp(
        'jti-old',
        USER,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        req,
        {
          code: '123456',
          trusted: false,
        },
      )
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRequestDataError)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
    }

    expect(userMfaTotpService.verifyTotp).not.toHaveBeenCalled()
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
  })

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

  it('webauthn：非法 x-client-type → 40099，service 未调用、cookie 未回种', async () => {
    const { controller, userMfaWebauthnService, authCookieService } = makeWebauthn()

    try {
      await controller.verifyAuthentication(
        'jti-old',
        USER,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        requestWith('smart-fridge'),
        { trusted: false, response: {} } as never,
      )
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRequestDataError)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
    }

    expect(userMfaWebauthnService.verifyAuthentication).not.toHaveBeenCalled()
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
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
