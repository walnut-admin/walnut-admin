import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it } from 'vitest'
import { AuthRequestOriginGuard, isAllowedAuthRequestOrigin } from '../auth-request-origin.guard'

/**
 * refresh / signout 的 CSRF 第二道闸（cookie 第一道是 SameSite=Lax）。
 * 判据：Origin 优先、Referer 回落；两者都缺失放行（CLI / 原生）；
 * 同源或白名单放行；`Origin: null` / 非法 URL 拒绝。
 */

const ALLOW_ORIGINS = ['https://www.walnut-admin.com', 'https://127.0.0.1:3100']

describe('isAllowedAuthRequestOrigin', () => {
  it('无 Origin / Referer（CLI / 原生）→ 放行', () => {
    expect(isAllowedAuthRequestOrigin({ protocol: 'https', host: 'api.example.com' })).toBe(true)
  })

  it('同源 Origin 与请求 Host → 放行', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'http://127.0.0.1:49152',
        protocol: 'http',
        host: '127.0.0.1:49152',
      }),
    ).toBe(true)
  })

  it('白名单 Origin 命中 → 放行（反代后 Host 变了也能过）', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'https://www.walnut-admin.com',
        protocol: 'http',
        host: 'backend:3000',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(true)
  })

  it('跨站 Origin → 拒绝', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'https://evil.example.com',
        protocol: 'https',
        host: 'www.walnut-admin.com',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(false)
  })

  it('缺失 Origin 时用 Referer 的 origin 判定', () => {
    expect(
      isAllowedAuthRequestOrigin({
        referer: 'https://www.walnut-admin.com/auth/signin?x=1',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(true)

    expect(
      isAllowedAuthRequestOrigin({
        referer: 'https://evil.example.com/attack.html',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(false)
  })

  it('伪造 Origin（null / 非法 URL / 非 http(s)）→ 拒绝（头存在但不可信）', () => {
    for (const origin of ['null', 'not a url', 'file:///etc/passwd', 'ftp://example.com']) {
      expect(
        isAllowedAuthRequestOrigin({
          origin,
          protocol: 'https',
          host: 'www.walnut-admin.com',
          allowOrigins: ALLOW_ORIGINS,
        }),
        origin,
      ).toBe(false)
    }
  })

  it('同源比较忽略默认端口写法（URL.origin 归一化）', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'https://www.walnut-admin.com:443',
        protocol: 'https',
        host: 'www.walnut-admin.com',
      }),
    ).toBe(true)
  })
})

describe('authRequestOriginGuard', () => {
  function createGuard(allowOrigin: string | string[] | undefined) {
    return new AuthRequestOriginGuard({
      get: (key: string) => (key === 'middleware.cors.allowOrigin' ? allowOrigin : undefined),
    } as never)
  }

  function contextOf(request: {
    origin?: string
    referer?: string
    host?: string
    protocol?: string
  }) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: {
            ...(request.origin === undefined ? {} : { origin: request.origin }),
            ...(request.referer === undefined ? {} : { referer: request.referer }),
            ...(request.host === undefined ? {} : { host: request.host }),
          },
          protocol: request.protocol,
        }),
      }),
    } as never
  }

  it('白名单内 → 放行', () => {
    const guard = createGuard(ALLOW_ORIGINS)

    expect(
      guard.canActivate(
        contextOf({ origin: 'https://www.walnut-admin.com', protocol: 'http', host: 'backend' }),
      ),
    ).toBe(true)
  })

  it('跨站 Origin → 40000（受控 BadRequest，不是 500）', () => {
    const guard = createGuard(ALLOW_ORIGINS)

    expect(() =>
      guard.canActivate(
        contextOf({
          origin: 'https://evil.example.com',
          protocol: 'https',
          host: 'www.walnut-admin.com',
        }),
      ),
    ).toThrow(WalnutAdminExceptionBadRequest)
  })

  it('无 Origin 的 CLI 请求 → 放行', () => {
    const guard = createGuard(ALLOW_ORIGINS)

    expect(guard.canActivate(contextOf({}))).toBe(true)
  })

  it('配置缺失（undefined）但同源 → 仍放行', () => {
    const guard = createGuard(undefined)

    expect(
      guard.canActivate(
        contextOf({
          origin: 'https://www.walnut-admin.com',
          protocol: 'https',
          host: 'www.walnut-admin.com',
        }),
      ),
    ).toBe(true)
  })
})
