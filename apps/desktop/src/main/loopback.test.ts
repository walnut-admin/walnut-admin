import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  applyDesktopClientTypeHeader,
  applyForwardedHeaders,
  DEFAULT_BACKEND_ORIGIN,
  DESKTOP_CLIENT_TYPE,
  isAllowedHost,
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

describe('applyDesktopClientTypeHeader', () => {
  function fakeRequest(headers: Record<string, string> = {}): IncomingMessage {
    return { headers } as unknown as IncomingMessage
  }

  it('缺失时注入 admin-desktop（反代请求的默认端声明）', () => {
    const req = fakeRequest()
    applyDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe(DESKTOP_CLIENT_TYPE)
  })

  it('已有声明不覆盖（客户端显式声明优先）', () => {
    const req = fakeRequest({ 'x-client-type': 'admin-web' })
    applyDesktopClientTypeHeader(req)
    expect(req.headers['x-client-type']).toBe('admin-web')
  })
})

describe('startLoopbackServer 参数校验', () => {
  it('非 http(s) 上游在监听前就报错（不创建服务）', async () => {
    await expect(
      startLoopbackServer({ distDir: '/nonexistent', backendOrigin: 'ftp://example.com' }),
    ).rejects.toThrow(/http\(s\) origin/)
  })
})
