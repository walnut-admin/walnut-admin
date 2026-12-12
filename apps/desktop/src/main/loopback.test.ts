import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  applyDesktopClientTypeHeader,
  applyForwardedHeaders,
  applyLoopbackOriginSignal,
  DEFAULT_BACKEND_ORIGIN,
  DESKTOP_CLIENT_TYPE,
  injectDesktopClientTypeHeader,
  isAllowedHost,
  LOOPBACK_ORIGIN_HEADER,
  resolveProxyTarget,
  startLoopbackServer,
  stripCookieDomain,
} from './loopback'

/**
 * 这里**只**覆盖不依赖上游的纯逻辑（路径映射 / 头构造 / Host 判定 / cookie 改写）。
 * 真正的静态与反代链路（含 WebSocket upgrade、登录态、socket.io）走
 * `test/smoke/app.spec.ts` 的真实后端 + 真 Electron 集成用例 —— 不给代理造 mock 上游。
 */
describe('resolveProxyTarget', () => {
  const edge = { backendOrigin: DEFAULT_BACKEND_ORIGIN }

  it('生产边缘模式：路径原样透传（由边缘 nginx 做 /api → /w/v1 改写）', () => {
    expect(resolveProxyTarget('/api/users?page=2', edge)).toEqual({
      kind: 'api',
      target: 'https://www.walnut-admin.com',
      path: '/api/users?page=2',
    })
    expect(resolveProxyTarget('/socket/?EIO=4', edge)).toEqual({
      kind: 'socket',
      target: 'https://www.walnut-admin.com',
      path: '/socket/?EIO=4',
    })
  })

  it('本机直连模式：剥掉挂载前缀，base path 由 target 带上', () => {
    const local = {
      backendOrigin: 'http://127.0.0.1:3000/w/v1',
      socketOrigin: 'http://127.0.0.1:5181/walnut-path',
    }

    expect(resolveProxyTarget('/api/auth/login?x=1', local)).toEqual({
      kind: 'api',
      target: 'http://127.0.0.1:3000/w/v1',
      path: '/auth/login?x=1',
    })
    expect(resolveProxyTarget('/api', local)).toEqual({
      kind: 'api',
      target: 'http://127.0.0.1:3000/w/v1',
      path: '/',
    })
    expect(resolveProxyTarget('/socket/?EIO=4&transport=polling', local)).toEqual({
      kind: 'socket',
      target: 'http://127.0.0.1:5181/walnut-path',
      path: '/?EIO=4&transport=polling',
    })
  })

  it('socketOrigin 缺省时回退 backendOrigin', () => {
    const result = resolveProxyTarget('/socket/x', { backendOrigin: 'http://127.0.0.1:3000/s' })
    expect(result?.target).toBe('http://127.0.0.1:3000/s')
  })

  it('同前缀但不是路径段的请求不当成代理（/apix、/socketx）', () => {
    expect(resolveProxyTarget('/apix/users', edge)).toBeNull()
    expect(resolveProxyTarget('/socketx/users', edge)).toBeNull()
    expect(resolveProxyTarget('/assets/index.js', edge)).toBeNull()
  })
})

describe('stripCookieDomain', () => {
  it('只剥 Domain，其余属性原样保留', () => {
    expect(
      stripCookieDomain('SESSION=abc; Domain=.walnut-admin.com; Path=/; Secure; HttpOnly'),
    ).toBe('SESSION=abc; Path=/; Secure; HttpOnly')
    expect(stripCookieDomain('DEVICE=def; Path=/; HttpOnly')).toBe('DEVICE=def; Path=/; HttpOnly')
    expect(stripCookieDomain('a=1; domain=localhost; Path=/')).toBe('a=1; Path=/')
  })
})

describe('isAllowedHost', () => {
  const port = 45678

  it('只放行 127.0.0.1 / localhost 且端口一致', () => {
    expect(isAllowedHost(`127.0.0.1:${port}`, port)).toBe(true)
    expect(isAllowedHost(`LOCALHOST:${port}`, port)).toBe(true)
    expect(isAllowedHost(`127.0.0.1:${port + 1}`, port)).toBe(false)
    expect(isAllowedHost('evil.example', port)).toBe(false)
    expect(isAllowedHost(undefined, port)).toBe(false)
  })
})

describe('applyForwardedHeaders', () => {
  function fakeRequest(remoteAddress: string | undefined): IncomingMessage {
    return { headers: {}, socket: { remoteAddress } } as unknown as IncomingMessage
  }

  it('覆盖 XFF / X-Real-IP，并按上游协议写 X-Forwarded-Proto', () => {
    const req = fakeRequest('::ffff:127.0.0.1')
    applyForwardedHeaders(req, 'https://www.walnut-admin.com')
    expect(req.headers['x-forwarded-for']).toBe('127.0.0.1')
    expect(req.headers['x-real-ip']).toBe('127.0.0.1')
    expect(req.headers['x-forwarded-proto']).toBe('https')

    const local = fakeRequest('127.0.0.1')
    applyForwardedHeaders(local, 'http://127.0.0.1:3000/w/v1')
    expect(local.headers['x-forwarded-proto']).toBe('http')
  })
})

/**
 * /api 反代的 clientType 口径：admin 产物在请求拦截器里**无条件**声明 `admin-web`，
 * 那是「浏览器形态」的默认值，不是壳内页面的真实端。桌面壳必须把它纠正成
 * `admin-desktop`，否则 admin-desktop 的端级策略 / 审计 / 独立会话在真实桌面壳里
 * 永不生效（服务端只按声明头选端）。
 */
describe('applyDesktopClientTypeHeader（/api 规则）', () => {
  function fakeRequest(
    headers: Record<string, string | string[] | undefined> = {},
  ): IncomingMessage {
    return { headers } as unknown as IncomingMessage
  }

  it('缺失时注入 admin-desktop（壳内页面的默认端声明）', () => {
    const req = fakeRequest()
    applyDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe(DESKTOP_CLIENT_TYPE)
  })

  it('admin 产物的 admin-web 声明被纠正为 admin-desktop（真实桌面壳的落库依据）', () => {
    const req = fakeRequest({ 'x-client-type': 'admin-web' })
    applyDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe(DESKTOP_CLIENT_TYPE)
  })

  it('已是 admin-desktop 时保持', () => {
    const req = fakeRequest({ 'x-client-type': DESKTOP_CLIENT_TYPE })
    applyDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe(DESKTOP_CLIENT_TYPE)
  })

  it('其他明确声明保留（只纠正默认值；未来壳内页面可按能力声明自己的端）', () => {
    for (const clientType of ['miniapp', 'mobile-app', 'smart-fridge']) {
      const req = fakeRequest({ 'x-client-type': clientType })
      applyDesktopClientTypeHeader(req)
      expect(req.headers['x-client-type'], clientType).toBe(clientType)
    }
  })
})

/**
 * /socket 通道不承载登录 / 刷新 / 审计的端级决策：保持原语义（只补缺失，
 * 不改写已有声明），避免这次 /api 修复把 socket 的转发行为也一起改掉。
 * 普通静态资源在本地直接回文件、根本不经过反代，更不会被写头。
 */
describe('injectDesktopClientTypeHeader（/socket 通道）', () => {
  function fakeRequest(
    headers: Record<string, string | string[] | undefined> = {},
  ): IncomingMessage {
    return { headers } as unknown as IncomingMessage
  }

  it('缺失时补 admin-desktop', () => {
    const req = fakeRequest()
    injectDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe(DESKTOP_CLIENT_TYPE)
  })

  it('已有声明原样保留（/socket 不套用 /api 的 admin-web 纠正规则）', () => {
    const req = fakeRequest({ 'x-client-type': 'admin-web' })
    injectDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe('admin-web')
  })
})

/**
 * loopback 同源信任信号：Host / X-Forwarded-Proto 保持「上游口径」不变（ADR 0040
 * Decision 3），auth 端点能否过 Origin 守卫取决于本信号，而不是改写 Host/协议 ——
 * 保留 loopback Host 会让生产边缘 nginx 落到默认 vhost，`/api → /w/v1` 改写失效。
 * 因此这里按「Origin 是否恰为 loopback 页面自身」覆盖，auth 与普通 API 同口径。
 */
describe('applyLoopbackOriginSignal', () => {
  function fakeRequest(headers: Record<string, string> = {}): IncomingMessage {
    return { headers } as unknown as IncomingMessage
  }

  it('origin 恰为 loopback 页面自身 → 注入信号（auth 与普通 API 一致）', () => {
    for (const path of ['/api/auth/refresh', '/api/auth/signout', '/api/system/user/list']) {
      const req = fakeRequest({ host: '127.0.0.1:54321', origin: 'http://127.0.0.1:54321' })
      applyLoopbackOriginSignal(req)
      expect(req.headers[LOOPBACK_ORIGIN_HEADER], path).toBe('http://127.0.0.1:54321')
    }
  })

  it('localhost 页面与 127.0.0.1 页面各自匹配自己的 Host', () => {
    const localhost = fakeRequest({ host: 'localhost:54321', origin: 'http://localhost:54321' })
    applyLoopbackOriginSignal(localhost)
    expect(localhost.headers[LOOPBACK_ORIGIN_HEADER]).toBe('http://localhost:54321')

    const ip = fakeRequest({ host: '127.0.0.1:54321', origin: 'http://127.0.0.1:54321' })
    applyLoopbackOriginSignal(ip)
    expect(ip.headers[LOOPBACK_ORIGIN_HEADER]).toBe('http://127.0.0.1:54321')
  })

  it('本机其他端口 / 远端站点 / Origin: null → 不注入（跨站由后端 40000）', () => {
    for (const origin of [
      'http://127.0.0.1:9999',
      'https://evil.example.com',
      'null',
      'https://127.0.0.1:54321',
    ]) {
      const req = fakeRequest({ host: '127.0.0.1:54321', origin })
      applyLoopbackOriginSignal(req)
      expect(req.headers[LOOPBACK_ORIGIN_HEADER], origin).toBeUndefined()
    }
  })

  it('客户端伪造的同名头会被清掉（信号只能由 Host + Origin 现算）', () => {
    const req = fakeRequest({
      host: '127.0.0.1:54321',
      origin: 'https://evil.example.com',
      [LOOPBACK_ORIGIN_HEADER]: 'http://127.0.0.1:54321',
    })
    applyLoopbackOriginSignal(req)
    expect(req.headers[LOOPBACK_ORIGIN_HEADER]).toBeUndefined()
  })

  it('origin 缺失时回落 Referer 的 origin', () => {
    const req = fakeRequest({
      host: '127.0.0.1:54321',
      referer: 'http://127.0.0.1:54321/auth/signin?redirect=/home',
    })
    applyLoopbackOriginSignal(req)
    expect(req.headers[LOOPBACK_ORIGIN_HEADER]).toBe('http://127.0.0.1:54321')

    const crossSite = fakeRequest({
      host: '127.0.0.1:54321',
      referer: 'https://evil.example.com/attack.html',
    })
    applyLoopbackOriginSignal(crossSite)
    expect(crossSite.headers[LOOPBACK_ORIGIN_HEADER]).toBeUndefined()
  })
})

describe('startLoopbackServer 参数校验', () => {
  it('非 http(s) 上游在监听前就报错（不创建服务）', async () => {
    await expect(
      startLoopbackServer({ distDir: '/nonexistent', backendOrigin: 'ftp://example.com' }),
    ).rejects.toThrow(/http\(s\) origin/)
  })
})
