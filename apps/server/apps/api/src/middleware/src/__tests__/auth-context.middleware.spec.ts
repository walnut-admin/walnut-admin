import { isDev } from '@walnut-server/config/utils/env'
import { describe, expect, it, vi } from 'vitest'
import { AuthContextMiddleware } from '../auth-context.middleware'

/**
 * K0 · AuthContextMiddleware。
 *
 * 只钉**请求事实**：transport 从 id / realIp / isPostman / isDev 填充；declaration 按
 * header → body → query 解析，非法值 `valid=false` 且**不抛错**（40099 留给 K1 的
 * RealmGuard）。不查 Redis/PG、不改任何判定。
 */

function createRequest(overrides: Record<string, unknown> = {}): IWalnutAdminExpressRequest {
  return {
    headers: {},
    body: {},
    query: {},
    id: 'req-1',
    method: 'POST',
    path: '/auth/login',
    ip: '10.0.0.1',
    realIp: '203.0.113.10',
    isPostman: false,
    ...overrides,
  } as unknown as IWalnutAdminExpressRequest
}

function run(request: IWalnutAdminExpressRequest): {
  next: ReturnType<typeof vi.fn>
  auth: IWalnutAdminAuthContext
} {
  const next = vi.fn()

  new AuthContextMiddleware().use(request, {} as IWalnutAdminExpressResponse, next)

  return { next, auth: request.auth! }
}

describe('authContextMiddleware：transport', () => {
  it('从 req.id / ip / realIp / isPostman / isDev 填充', () => {
    const request = createRequest({
      id: 'req-abc',
      ip: '10.1.1.1',
      realIp: '198.51.100.7',
      isPostman: true,
    })

    const { auth } = run(request)

    expect(auth.transport).toEqual({
      ip: '10.1.1.1',
      realIp: '198.51.100.7',
      isPostman: true,
      isDev,
    })
    expect(auth.requestId).toBe('req-abc')
    expect(auth.method).toBe('POST')
    expect(auth.path).toBe('/auth/login')
    expect(auth.route).toBeNull()
    expect(auth.stage).toBe('pre-auth')
  })

  it('req.route.path 存在时写入 route', () => {
    const request = createRequest({ route: { path: '/auth/login' } })

    const { auth } = run(request)

    expect(auth.route).toBe('/auth/login')
  })
})

describe('authContextMiddleware：declaration 解析', () => {
  it('header 声明优先：x-client-type=miniapp → clientType / derivedRealm=app', () => {
    const request = createRequest({
      headers: { 'x-client-type': 'miniapp' },
      body: { clientType: 'admin-desktop' },
      query: { clientType: 'mobile-app' },
    })

    const { auth } = run(request)

    expect(auth.declaration).toEqual({
      clientType: 'miniapp',
      raw: 'miniapp',
      source: 'header',
      valid: true,
      derivedRealm: 'app',
    })
  })

  it('无 header 时读 body.clientType', () => {
    const request = createRequest({
      body: { clientType: 'admin-desktop' },
      query: { clientType: 'miniapp' },
    })

    const { auth } = run(request)

    expect(auth.declaration.clientType).toBe('admin-desktop')
    expect(auth.declaration.source).toBe('body')
    expect(auth.declaration.derivedRealm).toBe('admin')
  })

  it('无 header/body 时读 query.clientType；数组取第一个', () => {
    const request = createRequest({
      query: { clientType: ['miniapp', 'mobile-app'] },
    })

    const { auth } = run(request)

    expect(auth.declaration.clientType).toBe('miniapp')
    expect(auth.declaration.source).toBe('query')
    expect(auth.declaration.derivedRealm).toBe('app')
  })

  it('非法声明：valid=false、clientType=null、保留 raw，不抛错且 next 被调用', () => {
    const request = createRequest({
      headers: { 'x-client-type': 'not-a-client' },
      body: { clientType: 'miniapp' },
    })

    const { auth, next } = run(request)

    expect(next).toHaveBeenCalledTimes(1)
    expect(auth.declaration).toEqual({
      clientType: null,
      raw: 'not-a-client',
      source: 'header',
      valid: false,
      // 非法声明的 realm 推导按默认端（admin-web），不因声明值改变
      derivedRealm: 'admin',
    })
  })

  it('未声明：source=none、valid=true、clientType=null、derivedRealm=admin（默认端）', () => {
    const { auth } = run(createRequest())

    expect(auth.declaration).toEqual({
      clientType: null,
      raw: null,
      source: 'none',
      valid: true,
      derivedRealm: 'admin',
    })
  })

  it('空字符串 / 空数组按未声明处理（与 login 侧 readString 口径一致）', () => {
    const { auth } = run(
      createRequest({
        headers: { 'x-client-type': '' },
        body: { clientType: '' },
        query: { clientType: [] },
      }),
    )

    expect(auth.declaration.source).toBe('none')
    expect(auth.declaration.valid).toBe(true)
  })
})

describe('authContextMiddleware：写入位置', () => {
  it('在 req.auth 上创建上下文，不动其它请求字段', () => {
    const request = createRequest({
      headers: { 'x-client-type': 'admin-web' },
      risk: { level: 'unknown' },
    })

    run(request)

    expect(request.auth).toBeDefined()
    expect(request.auth?.declaration.clientType).toBe('admin-web')
    // 未触碰既有请求事实
    expect((request as unknown as { risk: unknown }).risk).toEqual({ level: 'unknown' })
  })
})
