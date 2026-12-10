import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { assertEndpointClientAllowed, resolveClientContext } from '../client-context'

/**
 * P1-2（2026-12-11）：端上下文解析。
 *
 * 来源优先级：header `x-client-type` → body.clientType → query.clientType → 默认
 * admin-web。非法值受控 40099（不静默降级 —— 否则「打错端名」会以 admin-web 身份
 * 拿到 token，跨端混用检查反而失真）。
 */

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

describe('resolveClientContext', () => {
  it('未声明 → admin-web / admin / browser（既有客户端零回归）', () => {
    const context = resolveClientContext({})

    expect(context).toEqual({
      clientType: 'admin-web',
      realm: 'admin',
      isBrowser: true,
      declared: false,
    })
  })

  it('header 优先于 body / query', () => {
    const context = resolveClientContext({
      headers: { 'x-client-type': 'miniapp' },
      body: { clientType: 'mobile-app' },
      query: { clientType: 'admin-desktop' },
    })

    expect(context.clientType).toBe('miniapp')
    expect(context.realm).toBe('app')
    expect(context.isBrowser).toBe(false)
    expect(context.declared).toBe(true)
  })

  it('body 优先于 query', () => {
    const context = resolveClientContext({
      body: { clientType: 'mobile-app' },
      query: { clientType: 'admin-web' },
    })
    expect(context.clientType).toBe('mobile-app')
  })

  it('四个端到 realm / 通道的映射', () => {
    expect(resolveClientContext({ headers: { 'x-client-type': 'admin-web' } }).realm).toBe('admin')
    expect(resolveClientContext({ headers: { 'x-client-type': 'admin-desktop' } }).isBrowser).toBe(
      true,
    )
    expect(resolveClientContext({ headers: { 'x-client-type': 'miniapp' } }).realm).toBe('app')
    expect(resolveClientContext({ headers: { 'x-client-type': 'mobile-app' } }).isBrowser).toBe(
      false,
    )
  })

  it('非法 clientType → 40099（受控，不静默降级）', () => {
    try {
      resolveClientContext({ headers: { 'x-client-type': 'smart-fridge' } })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionRequestDataError)
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
    }
  })

  it('assertEndpointClientAllowed：声明外 → 40122', () => {
    const context = resolveClientContext({ headers: { 'x-client-type': 'miniapp' } })

    expect(() => assertEndpointClientAllowed(context, ['admin-web', 'admin-desktop'])).toThrow(
      WalnutAdminExceptionClientNotAllowed,
    )

    try {
      assertEndpointClientAllowed(context, ['admin-web', 'admin-desktop'])
    } catch (error) {
      expect(codeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    }

    expect(() => assertEndpointClientAllowed(context, ['miniapp'])).not.toThrow()
  })
})
