import type { ExecutionContext } from '@nestjs/common'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionRefreshTokenExpired,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthRefreshEntryGuard } from '../refresh-entry.guard'

/**
 * P2 收口（2026-12-11）：MFA verify 端点的事务外 RT 入口闸。
 *
 * 与 JwtRefreshGuard 同口径 —— guards 先于 @WalnutTx 拦截器执行，撤销 / reuse /
 * 绝对过期在这里处理，事务内轮换失败回滚不会把撤销写入一起回滚。
 *
 * RT-01（2026-12-11 安全复审）：入口闸把**调用者 AT 的 userId + 当前 deviceId**
 * 一并传给 `getTokenByJti` —— 撤销副作用只对归属一致的 RT 行触发。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

function contextOf(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      // cookie-parser 正常装配时恒有 signedCookies；缺失它 getWalnutAdminCookie 会判 40000
      getRequest: () => ({
        signedCookies: {},
        user: { userId: USER_ID },
        headers: { 'x-device-id': DEVICE_ID },
        ...request,
      }),
    }),
  } as unknown as ExecutionContext
}

function makeGuard(getTokenByJti = vi.fn(async () => 'real-rt')) {
  return {
    guard: new AuthRefreshEntryGuard({ getTokenByJti } as never),
    getTokenByJti,
  }
}

describe('authRefreshEntryGuard：MFA verify 的入口闸', () => {
  it('cookie / header / body 三通道取 jti，命中即放行', async () => {
    const { guard, getTokenByJti } = makeGuard()

    await expect(
      guard.canActivate(
        contextOf({ headers: { 'x-refresh-token': 'jti-header', 'x-device-id': DEVICE_ID } }),
      ),
    ).resolves.toBe(true)
    expect(getTokenByJti).toHaveBeenCalledWith('jti-header', {
      userId: USER_ID,
      deviceId: DEVICE_ID,
    })

    await expect(
      guard.canActivate(contextOf({ body: { refreshToken: 'jti-body' } })),
    ).resolves.toBe(true)
    expect(getTokenByJti).toHaveBeenLastCalledWith('jti-body', {
      userId: USER_ID,
      deviceId: DEVICE_ID,
    })
  })

  it('rt-01：调用者 AT 的 userId/deviceId 随 jti 一起交给入口闸', async () => {
    const { guard, getTokenByJti } = makeGuard()

    await expect(
      guard.canActivate(
        contextOf({
          user: { userId: USER_ID },
          headers: { 'x-device-id': DEVICE_ID, 'x-refresh-token': 'jti-foreign' },
        }),
      ),
    ).resolves.toBe(true)

    expect(getTokenByJti).toHaveBeenCalledWith('jti-foreign', {
      userId: USER_ID,
      deviceId: DEVICE_ID,
    })
  })

  it('rt-01：缺调用者 AT（user 缺失）→ 40101，且不查 RT 行（不退化成只凭 jti 撤销）', async () => {
    const { guard, getTokenByJti } = makeGuard()

    await expect(
      guard.canActivate(contextOf({ user: undefined, headers: { 'x-refresh-token': 'jti-x' } })),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(getTokenByJti).not.toHaveBeenCalled()
  })

  it('缺 jti 时按空串查询 → 40102（与 refresh 缺 RT 同语义）', async () => {
    const getTokenByJti = vi.fn(async () => {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    })
    const { guard } = makeGuard(getTokenByJti)

    await expect(guard.canActivate(contextOf({}))).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenExpired,
    )
    expect(getTokenByJti).toHaveBeenCalledWith('', {
      userId: USER_ID,
      deviceId: DEVICE_ID,
    })
  })

  it('撤销 / reuse / 绝对过期的异常原样上抛（入口闸不吞错误码）', async () => {
    const getTokenByJti = vi.fn(async () => {
      throw new Error('rt-reuse-40124')
    })
    const { guard } = makeGuard(getTokenByJti)

    await expect(
      guard.canActivate(contextOf({ headers: { 'x-refresh-token': 'jti-old' } })),
    ).rejects.toThrow('rt-reuse-40124')
  })
})
