import { describe, expect, it } from 'vitest'
import { resolveClientTransportFacts, shouldExposeRefreshTokenInBody } from '../client-context'

/**
 * 端传输事实解析（K4）。
 * 来源优先级：`req.auth.declaration`（AuthContextMiddleware 已解析）→ header
 * `x-client-type` → body.clientType → query.clientType → 默认 admin-web。
 * 本函数只描述事实：非法声明回落默认端、不抛 40099（40099 由 RealmGuard 对
 * 消费声明的入口抛出）。
 */

function declarationOf(
  clientType: 'admin-web' | 'admin-desktop' | 'miniapp' | 'mobile-app' | null,
  options: { source?: 'header' | 'body' | 'query' | 'none'; valid?: boolean } = {},
) {
  return {
    declaration: {
      clientType,
      raw: clientType,
      source: options.source ?? (clientType === null ? 'none' : 'header'),
      valid: options.valid ?? true,
    },
  }
}

describe('resolveClientTransportFacts', () => {
  it('未声明 → admin-web / browser（既有客户端零回归；K7a 不再携带 realm）', () => {
    const context = resolveClientTransportFacts({})

    expect(context).toEqual({
      clientType: 'admin-web',
      isBrowser: true,
      declared: false,
    })
  })

  it('header 优先于 body / query', () => {
    const context = resolveClientTransportFacts({
      headers: { 'x-client-type': 'miniapp' },
      body: { clientType: 'mobile-app' },
      query: { clientType: 'admin-desktop' },
    })

    expect(context.clientType).toBe('miniapp')
    expect(context.isBrowser).toBe(false)
    expect(context.declared).toBe(true)
    // K7a：载体不再自报/推导 realm —— realm 只来自账号
    expect(context).not.toHaveProperty('realm')
  })

  it('body 优先于 query', () => {
    const context = resolveClientTransportFacts({
      body: { clientType: 'mobile-app' },
      query: { clientType: 'admin-web' },
    })
    expect(context.clientType).toBe('mobile-app')
  })

  it('四端到传输通道的映射（realm 由账号决定，不在此处）', () => {
    expect(
      resolveClientTransportFacts({ headers: { 'x-client-type': 'admin-web' } }).isBrowser,
    ).toBe(true)
    expect(
      resolveClientTransportFacts({ headers: { 'x-client-type': 'admin-desktop' } }).isBrowser,
    ).toBe(true)
    expect(resolveClientTransportFacts({ headers: { 'x-client-type': 'miniapp' } }).isBrowser).toBe(
      false,
    )
    expect(
      resolveClientTransportFacts({ headers: { 'x-client-type': 'mobile-app' } }).isBrowser,
    ).toBe(false)
  })

  it('已移除的 admin-mobile 声明不再合法（传输事实回落默认 admin-web，40099 归准入层）', () => {
    const facts = resolveClientTransportFacts({ headers: { 'x-client-type': 'admin-mobile' } })
    expect(facts.clientType).toBe('admin-web')
    expect(facts.isBrowser).toBe(true)
  })

  it('有 AuthContext declaration 时以其为准（不再重复解析 header/body）', () => {
    const context = resolveClientTransportFacts({
      auth: declarationOf('admin-desktop'),
      headers: { 'x-client-type': 'miniapp' },
    })

    expect(context).toMatchObject({
      clientType: 'admin-desktop',
      isBrowser: true,
      declared: true,
    })
  })

  it('未声明（source=none）→ declared=false，按默认 admin-web', () => {
    const context = resolveClientTransportFacts({ auth: declarationOf(null) })

    expect(context).toEqual({
      clientType: 'admin-web',
      isBrowser: true,
      declared: false,
    })
  })

  it('非法声明不再抛 40099：回落默认端，declared=true（准入层负责拒绝）', () => {
    const context = resolveClientTransportFacts({
      auth: declarationOf(null, { source: 'header', valid: false }),
    })

    expect(context).toEqual({
      clientType: 'admin-web',
      isBrowser: true,
      declared: true,
    })
  })
})

/**
 * 响应体是否回 jti 只看 RT 行的 client_type（服务端签发值）。
 * 浏览器 / 桌面壳一律只走 HttpOnly cookie —— 即使请求自报 miniapp。
 */
describe('shouldExposeRefreshTokenInBody', () => {
  it('浏览器 / 桌面壳 → false（即使声明成 miniapp 也不回 body）', () => {
    expect(shouldExposeRefreshTokenInBody('admin-web')).toBe(false)
    expect(shouldExposeRefreshTokenInBody('admin-desktop')).toBe(false)
  })

  it('原生端（miniapp / mobile-app）→ true（没有 cookie jar，必须从 body 拿轮换后的新 jti）', () => {
    expect(shouldExposeRefreshTokenInBody('miniapp')).toBe(true)
    expect(shouldExposeRefreshTokenInBody('mobile-app')).toBe(true)
  })

  it('回归：浏览器 + 声明 miniapp —— 行值是 admin-web，判定不受声明影响', () => {
    const declared = resolveClientTransportFacts({ headers: { 'x-client-type': 'miniapp' } })
    expect(declared.clientType).toBe('miniapp')

    // 行值来自登录时写入的 admin-web（自报不能改写 RT 行）
    expect(shouldExposeRefreshTokenInBody('admin-web')).toBe(false)
  })
})
