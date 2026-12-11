import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminExceptionRefreshTokenExpired } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthRefreshEntryGuard } from '../refresh-entry.guard'

/**
 * P2 收口（2026-12-11）：MFA verify 端点的事务外 RT 入口闸。
 *
 * 与 JwtRefreshGuard 同口径 —— guards 先于 @WalnutTx 拦截器执行，撤销 / reuse /
 * 绝对过期在这里处理，事务内轮换失败回滚不会把撤销写入一起回滚。
 */

function contextOf(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      // cookie-parser 正常装配时恒有 signedCookies；缺失它 getWalnutAdminCookie 会判 40000
      getRequest: () => ({ signedCookies: {}, ...request }),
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
      guard.canActivate(contextOf({ headers: { 'x-refresh-token': 'jti-header' } })),
    ).resolves.toBe(true)
    expect(getTokenByJti).toHaveBeenCalledWith('jti-header')

    await expect(
      guard.canActivate(contextOf({ body: { refreshToken: 'jti-body' } })),
    ).resolves.toBe(true)
    expect(getTokenByJti).toHaveBeenLastCalledWith('jti-body')
  })

  it('缺 jti 时按空串查询 → 40102（与 refresh 缺 RT 同语义）', async () => {
    const getTokenByJti = vi.fn(async () => {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    })
    const { guard } = makeGuard(getTokenByJti)

    await expect(guard.canActivate(contextOf({}))).rejects.toBeInstanceOf(
      WalnutAdminExceptionRefreshTokenExpired,
    )
    expect(getTokenByJti).toHaveBeenCalledWith('')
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
