import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthMfaController } from '../mfa.controller'

/**
 * `/auth/mfa/verify` 的端上下文 / 声明合法性由 RealmGuard 统一判定（K4 删除 controller
 * 手写 40099）；controller 只负责 RT 轮换与 cookie 回种。这里钉 sid 缺失的拒绝顺序
 * （HTTP 全链证据见 authz-p0.api-spec）。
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
  metrics?: { recordMfaVerify: ReturnType<typeof vi.fn> },
) {
  const authMfaService = { verifyMfaStatus: vi.fn(async () => result) }
  const authCookieService = { setRTJtiCookie: vi.fn() }
  const controller = new AuthMfaController(
    authMfaService as never,
    authCookieService as never,
    metrics as never,
  )
  return { controller, authMfaService, authCookieService, metrics }
}

function requestWith(clientType?: string): IWalnutAdminExpressRequest {
  return {
    signedCookies: {},
    headers: clientType === undefined ? {} : { 'x-client-type': clientType },
    body: { trusted: false },
  } as unknown as IWalnutAdminExpressRequest
}

describe('authMfaController.verify：轮换写腿与 sid 门控', () => {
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

describe('authMfaController.verify：MFA verify 指标', () => {
  it('成功路径记一条 success（realm / clientType 来自认证主体，factor=unknown）', async () => {
    const metrics = { recordMfaVerify: vi.fn() }
    const { controller } = makeController(
      { accessToken: 'at-new', jti: 'jti-new', clientType: 'miniapp' },
      metrics,
    )

    await controller.verify(
      'jti-old',
      { ...USER, realm: 'admin', ct: 'miniapp' },
      'dev-1',
      { em: EM } as unknown as WalnutTxContext,
      requestWith('miniapp'),
      { trusted: false },
    )

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'unknown',
      success: true,
    })
  })

  it('失败路径记一条 failure 并原样抛回异常；AT 缺少 realm/ct 时回落请求 AuthContext', async () => {
    const metrics = { recordMfaVerify: vi.fn() }
    const { controller, authMfaService, authCookieService } = makeController(undefined, metrics)
    const boom = new Error('mfa ticket expired')
    authMfaService.verifyMfaStatus.mockRejectedValueOnce(boom)
    const req = {
      ...requestWith('admin-web'),
      auth: { subject: { realm: 'admin', clientType: 'admin-web' } },
    } as unknown as IWalnutAdminExpressRequest

    await expect(
      controller.verify('jti-old', USER, 'dev-1', { em: EM } as unknown as WalnutTxContext, req, {
        trusted: false,
      }),
    ).rejects.toBe(boom)

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'admin-web',
      factor: 'unknown',
      success: false,
    })
    expect(authCookieService.setRTJtiCookie).not.toHaveBeenCalled()
  })
})
