import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Request, Response } from 'express'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { describe, expect, it, vi } from 'vitest'
import {
  isBearerTokenValid,
  isMetricsTokenConfigured,
  METRICS_PATH,
  mountMetricsRoute,
} from '../metrics.composition'

/**
 * `/internal/metrics` 的挂载契约（单测层，不依赖 HTTP 监听）。
 *
 * 判据（R3 计划 §3.1）：
 * - 默认关闭：`METRICS_ENABLED=false` / token 缺失或 <32 字符时不挂载（端点 404）；
 * - Bearer 鉴权：缺失 / 错误 token → 401 + `WWW-Authenticate`，且 `Cache-Control: no-store`；
 * - 正确 token → 200、Prometheus 文本 Content-Type、body 含注册表内容；
 * - 非 GET → 405 + `Allow: GET`；
 * - 比较用 SHA-256 定长摘要（不同长度也不抛错、不早退）。
 */

const VALID_TOKEN = 'metrics-token-0123456789abcdef-0123456789'

interface IInvocation {
  status: number
  headers: Record<string, string>
  body: unknown
}

type Handler = (req: Request, res: Response) => void | Promise<void>

function createFakeApp() {
  const routes = new Map<string, { get?: Handler; all?: Handler }>()

  const instance = {
    get(path: string, handler: Handler) {
      routes.set(path, { ...routes.get(path), get: handler })
      return instance
    },
    all(path: string, handler: Handler) {
      routes.set(path, { ...routes.get(path), all: handler })
      return instance
    },
  }

  const app = {
    getHttpAdapter: () => ({ getInstance: () => instance }),
  } as unknown as NestExpressApplication

  async function invoke(
    method: 'GET' | 'POST',
    headers: Record<string, string> = {},
  ): Promise<IInvocation> {
    const route = routes.get(METRICS_PATH)
    if (route === undefined) {
      return { status: 404, headers: {}, body: undefined }
    }

    const handler = method === 'GET' ? route.get : route.all
    if (handler === undefined) {
      return { status: 404, headers: {}, body: undefined }
    }

    const response = {
      statusCode: 200,
      headers: {} as Record<string, string>,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code
        return this
      },
      set(name: string, value: string) {
        this.headers[name] = value
        return this
      },
      json(body: unknown) {
        this.body = body
        return this
      },
      send(body: unknown) {
        this.body = body
        return this
      },
    }

    await handler({ method, headers } as unknown as Request, response as unknown as Response)

    return { status: response.statusCode, headers: response.headers, body: response.body }
  }

  return { app, invoke, routes }
}

describe('metrics token 配置判据', () => {
  it('启用且 token >= 32 字符才算配置完成', () => {
    expect(isMetricsTokenConfigured(VALID_TOKEN)).toBe(true)
    expect(isMetricsTokenConfigured('short')).toBe(false)
    expect(isMetricsTokenConfigured(undefined)).toBe(false)
  })

  it('bearer 校验：缺失 / 错误 / 大小写 scheme / 超长输入都不抛错', () => {
    expect(isBearerTokenValid(undefined, VALID_TOKEN)).toBe(false)
    expect(isBearerTokenValid('', VALID_TOKEN)).toBe(false)
    expect(isBearerTokenValid('Bearer wrong', VALID_TOKEN)).toBe(false)
    expect(isBearerTokenValid(`bearer ${VALID_TOKEN}`, VALID_TOKEN)).toBe(true)
    expect(isBearerTokenValid(`Bearer ${'x'.repeat(4096)}`, VALID_TOKEN)).toBe(false)
  })
})

describe('/internal/metrics 挂载契约', () => {
  it('未启用 → 不挂载（GET 落到框架 404）', async () => {
    const { app, invoke } = createFakeApp()
    const mounted = mountMetricsRoute(app, {
      enabled: false,
      token: VALID_TOKEN,
      metrics: () => new MetricsService(),
    })

    expect(mounted).toBe(false)
    await expect(invoke('GET')).resolves.toMatchObject({ status: 404 })
  })

  it('启用但 token 缺失 / 过短 → 不挂载（fail-closed）', () => {
    const { app } = createFakeApp()
    const logger = { warn: vi.fn(), error: vi.fn() }

    expect(
      mountMetricsRoute(app, {
        enabled: true,
        token: undefined,
        metrics: () => new MetricsService(),
        logger,
      }),
    ).toBe(false)

    expect(
      mountMetricsRoute(app, {
        enabled: true,
        token: 'too-short',
        metrics: () => new MetricsService(),
        logger,
      }),
    ).toBe(false)

    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it('无 token / 错误 token → 401 + WWW-Authenticate + no-store', async () => {
    const metrics = new MetricsService()
    const { app, invoke } = createFakeApp()
    mountMetricsRoute(app, { enabled: true, token: VALID_TOKEN, metrics: () => metrics })

    const anonymous = await invoke('GET')
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers['WWW-Authenticate']).toBe('Bearer')
    expect(anonymous.headers['Cache-Control']).toBe('no-store')

    const wrong = await invoke('GET', { authorization: 'Bearer wrong-token' })
    expect(wrong.status).toBe(401)
  })

  it('正确 token → 200、Prometheus Content-Type、Cache-Control: no-store', async () => {
    const metrics = new MetricsService()
    new AuthMetricsService(metrics).recordLoginAttempt({
      method: 'opaque',
      realm: 'admin',
      clientType: 'admin-web',
      success: true,
    })

    const { app, invoke } = createFakeApp()
    mountMetricsRoute(app, { enabled: true, token: VALID_TOKEN, metrics: () => metrics })

    const ok = await invoke('GET', { authorization: `Bearer ${VALID_TOKEN}` })

    expect(ok.status).toBe(200)
    expect(ok.headers['Content-Type']).toContain('text/plain')
    expect(ok.headers['Content-Type']).toContain('version=0.0.4')
    expect(ok.headers['Cache-Control']).toBe('no-store')
    expect(String(ok.body)).toContain(`# TYPE ${AUTH_METRIC_NAMES.loginAttempts} counter`)
    expect(String(ok.body)).not.toContain(VALID_TOKEN)
  })

  it('beforeRender 在 render 之前调用（清理指标 Redis 读回）', async () => {
    const metrics = new MetricsService()
    const order: string[] = []
    vi.spyOn(metrics, 'render').mockImplementation(async () => {
      order.push('render')
      return ''
    })

    const { app, invoke } = createFakeApp()
    mountMetricsRoute(app, {
      enabled: true,
      token: VALID_TOKEN,
      metrics: () => metrics,
      beforeRender: async () => {
        order.push('beforeRender')
      },
    })

    await invoke('GET', { authorization: `Bearer ${VALID_TOKEN}` })

    expect(order).toEqual(['beforeRender', 'render'])
  })

  it('beforeRender 失败 → 仍渲染本进程指标（200，不 500）', async () => {
    const metrics = new MetricsService()

    const { app, invoke } = createFakeApp()
    mountMetricsRoute(app, {
      enabled: true,
      token: VALID_TOKEN,
      metrics: () => metrics,
      beforeRender: async () => {
        throw new Error('redis blip')
      },
    })

    const ok = await invoke('GET', { authorization: `Bearer ${VALID_TOKEN}` })

    expect(ok.status).toBe(200)
    expect(String(ok.body)).toContain('# TYPE walnut_process_cpu_user_seconds_total counter')
  })

  it('非 GET → 405 + Allow: GET（不进入渲染）', async () => {
    const metrics = new MetricsService()
    const render = vi.spyOn(metrics, 'render')

    const { app, invoke } = createFakeApp()
    mountMetricsRoute(app, { enabled: true, token: VALID_TOKEN, metrics: () => metrics })

    const post = await invoke('POST', { authorization: `Bearer ${VALID_TOKEN}` })

    expect(post.status).toBe(405)
    expect(post.headers.Allow).toBe('GET')
    expect(post.headers['Cache-Control']).toBe('no-store')
    expect(render).not.toHaveBeenCalled()
  })

  it('渲染失败 → 500（不把内部错误写进响应）', async () => {
    const metrics = new MetricsService()
    vi.spyOn(metrics, 'render').mockRejectedValue(new Error('registry exploded'))

    const { app, invoke } = createFakeApp()
    mountMetricsRoute(app, { enabled: true, token: VALID_TOKEN, metrics: () => metrics })

    const failed = await invoke('GET', { authorization: `Bearer ${VALID_TOKEN}` })

    expect(failed.status).toBe(500)
    expect(failed.headers['Cache-Control']).toBe('no-store')
    expect(JSON.stringify(failed.body)).not.toContain('registry exploded')
  })
})
