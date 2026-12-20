import type { NextFunction } from 'express'
import { Logger } from '@nestjs/common'
import { buildMiddlewareConfig } from '@walnut-server/config/modules/middleware.config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CorsMiddleware } from '../cors.middleware'

/**
 * F-43（cors.middleware 侧）：`credentials: true` 是本项目 cookie 认证的硬需求，
 * 因此 allowOrigin 必须是**具体源**（通配源 + 凭据在浏览器侧必然被拒）。本文件用
 * 真 cors 中间件 + 最小 req/res 桩验证三件事：
 * 1) 白名单内的 Origin 被原样回写，且同时带 Access-Control-Allow-Credentials: true；
 * 2) 白名单外的 Origin **不**回写 ACAO（浏览器据此拒绝）；
 * 3) 一旦哪天 env 把 allowOrigin 改回通配，构造期 warn 一次（不静默）。
 */

const ALLOW_ORIGIN = ['https://127.0.0.1:3100', 'http://localhost:3000']

function createMiddleware(config: Record<string, unknown>) {
  return new CorsMiddleware({ get: (key: string) => config[key] } as never)
}

function invoke(
  middleware: CorsMiddleware,
  origin?: string,
  request: { method?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string | number | undefined> = {}
  const res = {
    statusCode: 200,
    setHeader: (key: string, value: string) => {
      headers[key.toLowerCase()] = value
    },
    getHeader: (key: string) => headers[key.toLowerCase()],
    end: vi.fn(),
  }
  const req = {
    method: request.method ?? 'GET',
    headers: { ...(origin === undefined ? {} : { origin }), ...request.headers },
  }
  const next = vi.fn() as unknown as NextFunction

  middleware.use(req as never, res as never, next)

  return { headers, next, res }
}

function baseConfig(allowOrigin: unknown) {
  return {
    'middleware.cors.allowOrigin': allowOrigin,
    'middleware.cors.allowMethod': ['GET', 'POST'],
    'middleware.cors.allowHeader': ['Authorization', 'Content-Type'],
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('corsMiddleware：显式源 + credentials: true', () => {
  it('白名单内的 Origin → 原样回写 ACAO，并带 Allow-Credentials: true', () => {
    const middleware = createMiddleware(baseConfig(ALLOW_ORIGIN))
    const { headers, next } = invoke(middleware, 'https://127.0.0.1:3100')

    expect(headers['access-control-allow-origin']).toBe('https://127.0.0.1:3100')
    expect(headers['access-control-allow-credentials']).toBe('true')
    expect(next).toHaveBeenCalledOnce()
  })

  it('白名单外的 Origin → 不回写 ACAO（只有 Vary），仍放行到下游（由浏览器拦响应）', () => {
    const middleware = createMiddleware(baseConfig(ALLOW_ORIGIN))
    const { headers, next } = invoke(middleware, 'https://evil.example.com')

    expect(headers['access-control-allow-origin']).toBeUndefined()
    expect(next).toHaveBeenCalledOnce()
  })

  it('无 Origin 头（同源 / 服务端直连）→ 不写 ACAO，也不报错', () => {
    const middleware = createMiddleware(baseConfig(ALLOW_ORIGIN))
    const { headers, next } = invoke(middleware)

    expect(headers['access-control-allow-origin']).toBeUndefined()
    expect(next).toHaveBeenCalledOnce()
  })

  it('prod 单源字符串配置同样生效（回写该源 + credentials）', () => {
    const middleware = createMiddleware(baseConfig('https://www.walnut-admin.com'))
    const { headers } = invoke(middleware, 'https://www.walnut-admin.com')

    expect(headers['access-control-allow-origin']).toBe('https://www.walnut-admin.com')
    expect(headers['access-control-allow-credentials']).toBe('true')
  })

  it('通配源 `*` → 构造期 warn 一次（通配 + 凭据在浏览器侧必然失败，不能静默）', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    createMiddleware(baseConfig('*'))

    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]?.[0])).toContain('credentials')
  })

  it('数组里混入 `*` 同样告警（白名单写法不是免死金牌）', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    createMiddleware(baseConfig(['*', ...ALLOW_ORIGIN]))

    expect(warn).toHaveBeenCalledOnce()
  })

  it('显式白名单不产生告警（正常路径没有噪声）', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    createMiddleware(baseConfig(ALLOW_ORIGIN))

    expect(warn).not.toHaveBeenCalled()
  })
})

/**
 * 把 `middleware.config` 产出的真实 allowHeader 喂进真 cors 中间件，按浏览器预检形态发
 * OPTIONS，断言响应头放行现行签名协议头（X-Sign-Version / X-Sign-Ticket 等）与凭据头；
 * 已退役的 X-Sign-Mode / X-Sign-Key-Id 不再被放行。
 */
describe('corsMiddleware：签名协议头预检', () => {
  const SIGNED_REQUEST_HEADERS = [
    'x-sign-version',
    'x-sign-ticket',
    'x-sign',
    'x-nonce',
    'x-timestamp',
    'x-device-id',
    'x-refresh-token',
    'x-client-type',
    'x-cap-token',
  ]

  function realAllowHeaderConfig() {
    const cors = buildMiddlewareConfig({ isProd: false }).cors as { allowHeader: string[] }

    return {
      'middleware.cors.allowOrigin': 'http://localhost:3000',
      'middleware.cors.allowMethod': ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      'middleware.cors.allowHeader': cors.allowHeader,
    }
  }

  it('签名 OPTIONS 预检 → 204，Access-Control-Allow-Headers 放行 X-Sign-Version / X-Sign-Ticket 等全部实发头', () => {
    const middleware = createMiddleware(realAllowHeaderConfig())
    const { headers, next, res } = invoke(middleware, 'http://localhost:3000', {
      method: 'OPTIONS',
      headers: {
        'access-control-request-method': 'GET',
        'access-control-request-headers': SIGNED_REQUEST_HEADERS.join(', '),
      },
    })

    const allowed = String(headers['access-control-allow-headers'] ?? '')
      .toLowerCase()
      .split(',')
      .map((header) => header.trim())

    expect(res.statusCode).toBe(204)
    expect(next).not.toHaveBeenCalled()
    expect(res.end).toHaveBeenCalledOnce()
    expect(headers['access-control-allow-origin']).toBe('http://localhost:3000')
    expect(headers['access-control-allow-credentials']).toBe('true')
    expect(allowed).toEqual(expect.arrayContaining(SIGNED_REQUEST_HEADERS))
    expect(allowed).not.toContain('x-sign-mode')
    expect(allowed).not.toContain('x-sign-key-id')
  })
})

/**
 * Round7 task-54：高价值响应签名 `X-Response-Sign` 不是 CORS safelisted 响应头。
 * 只把它加进 allowHeader（请求侧）不够 —— 浏览器跨源默认读不到它，必须配 exposedHeaders
 * （Access-Control-Expose-Headers），否则 dev（https://127.0.0.1:3100 → http://localhost:3000）
 * 客户端永远拿到 null → 白名单响应全量 fail-closed。
 */
describe('corsMiddleware：X-Response-Sign expose（Round7 响应签名）', () => {
  it('exposedHeaders 配置 → 写出 Access-Control-Expose-Headers: X-Response-Sign', () => {
    const middleware = createMiddleware({
      'middleware.cors.allowOrigin': ['https://127.0.0.1:3100'],
      'middleware.cors.allowMethod': ['GET'],
      'middleware.cors.allowHeader': ['Authorization'],
      'middleware.cors.exposedHeaders': ['X-Response-Sign'],
    })
    const { headers, next } = invoke(middleware, 'https://127.0.0.1:3100')
    expect(headers['access-control-expose-headers']).toBe('X-Response-Sign')
    expect(headers['access-control-allow-origin']).toBe('https://127.0.0.1:3100')
    expect(next).toHaveBeenCalledOnce()
  })

  it('未配置 exposedHeaders → 不写该头（既有行为不变）', () => {
    const middleware = createMiddleware({
      'middleware.cors.allowOrigin': ['https://127.0.0.1:3100'],
      'middleware.cors.allowMethod': ['GET'],
      'middleware.cors.allowHeader': ['Authorization'],
    })
    const { headers } = invoke(middleware, 'https://127.0.0.1:3100')
    expect(headers['access-control-expose-headers']).toBeUndefined()
  })

  it('真实 middleware.config：cors.exposedHeaders 已包含 X-Response-Sign', () => {
    const config = buildMiddlewareConfig() as { cors: { exposedHeaders?: string[] } }
    expect(config.cors.exposedHeaders).toEqual(['X-Response-Sign'])
  })
})
