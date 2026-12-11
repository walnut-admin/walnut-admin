import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthMfaController } from '../mfa.controller'

/**
 * `/auth/mfa/verify` 的端上下文解析必须先于任何写腿。
 * 非法 `x-client-type` 若在轮换之后才解析，响应会是 40099，但 RT 已撤销 + 新 jti 已
 * 回种 cookie —— 原生端拿不到 body 里的新 jti，永久丢失轮换后的令牌。
 * 这里用 controller 单测钉调用顺序（HTTP 全链证据见 authz-p0.api-spec）。
 */

const USER = {
  userId: 'user-1',
  sid: 'sid-1',
} as IWalnutAdminAccessTokenPayload

const EM = { __em: true }

function makeController(
  result: { accessToken: string; jti: string; clientType: string } = {
    accessToken: 'at-new',
    jti: 'jti-new',
    clientType: 'admin-web',
  },
) {
  const authMfaService = { verifyMfaStatus: vi.fn(async () => result) }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  const controller = new AuthMfaController(authMfaService as never, authCookieService as never)
  return { controller, authMfaService, authCookieService }
}

function requestWith(clientType?: string): IWalnutAdminExpressRequest {
  return {
    signedCookies: {},
    headers: clientType === undefined ? {} : { 'x-client-type': clientType },
    body: { trusted: false },
  } as unknown as IWalnutAdminExpressRequest
}

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

describe('authMfaController.verify：P2 端上下文先于轮换', () => {
  it('非法 x-client-type → 40099，service 未调用、cookie 未回种', async () => {
    const { controller, authMfaService, authCookieService } = makeController()
    const req = requestWith('smart-fridge')

    try {
      await controller.verify(
        'jti-old',
        USER,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        req,
        {
          trusted: false,
        },
      )
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRequestDataError)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
    }

    expect(authMfaService.verifyMfaStatus).not.toHaveBeenCalled()
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
  })

  it('行值为 miniapp：先解析上下文，再轮换；响应回 body 新 jti + clientType', async () => {
    const { controller, authMfaService, authCookieService } = makeController({
      accessToken: 'at-new',
      jti: 'jti-new',
      clientType: 'miniapp',
    })
    const req = requestWith('miniapp')

    const res = await controller.verify(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      req,
      { trusted: false },
    )

    expect(authMfaService.verifyMfaStatus).toHaveBeenCalledExactlyOnceWith(
      'jti-old',
      { trusted: false },
      'user-1',
      'sid-1',
      'dev-1',
      EM,
    )
    expect(authCookieService.setRTJtiCookie).toHaveBeenCalledExactlyOnceWith(req, 'jti-new')
    expect(res).toMatchObject({
      accessToken: 'at-new',
      clientType: 'miniapp',
      refreshToken: 'jti-new',
    })
  })

  it('浏览器端（admin-web）：cookie 回种，响应体不出现 refreshToken', async () => {
    const { controller } = makeController()
    const res = await controller.verify(
      'jti-old',
      USER,
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      requestWith('admin-web'),
      { trusted: false },
    )

    expect(res).toMatchObject({ accessToken: 'at-new', clientType: 'admin-web' })
    expect(res.refreshToken).toBeUndefined()
  })

  it('缺 sid 的 AT → 40101，且不轮换（写腿之前拒绝）', async () => {
    const { controller, authMfaService, authCookieService } = makeController()

    await expect(
      controller.verify(
        'jti-old',
        { userId: 'user-1' } as IWalnutAdminAccessTokenPayload,
        'dev-1',
        { em: EM } as unknown as WalnutTxContext,
        requestWith('admin-web'),
        { trusted: false },
      ),
    ).rejects.toMatchObject({
      response: { errCode: WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED },
    })

    expect(authMfaService.verifyMfaStatus).not.toHaveBeenCalled()
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
  })
})
