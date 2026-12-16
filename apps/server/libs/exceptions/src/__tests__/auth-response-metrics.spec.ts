import type { ArgumentsHost } from '@nestjs/common'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionRefreshTokenReuseDetected,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { I18nContext } from 'nestjs-i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  authMetricForResponseCode,
  authResponseMetrics,
  AuthResponseMetricsCounter,
  formatAuthMetricLine,
  normalizeAuthMetricPath,
  resetAuthResponseMetrics,
} from '../auth-response-metrics'
import { WalnutAdminFilterExceptionAll } from '../exception.filter'

/**
 * 40120-40124 的观测基线：计数落点在全局异常过滤器（受控拒绝的唯一出口）。
 * 隐私：行格式只允许枚举事件名 + 白名单元字段；jti / token / sessionKey 等一律 [redacted]。
 */

function createRequest() {
  return {
    id: 'req-auth-metrics',
    url: '/w/v1/auth/refresh',
    path: '/w/v1/auth/refresh',
    method: 'POST',
    headers: {},
    body: {},
    params: {},
    query: {},
  }
}

function createHost(request: ReturnType<typeof createRequest>) {
  const response = {
    setHeader: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  }
  response.status.mockImplementation(() => response)

  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost

  return { host, response }
}

function createFilter() {
  const reporter = { addErrorQueue: vi.fn().mockResolvedValue(true) }
  const blPath = { shouldSkip: vi.fn().mockReturnValue(false) }

  return new WalnutAdminFilterExceptionAll(
    blPath as unknown as ConstructorParameters<typeof WalnutAdminFilterExceptionAll>[0],
    reporter,
  )
}

describe('40120-40124 → 指标事件映射', () => {
  it.each([
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE, 'authz_version_stale'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH, 'client_mismatch'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'client_not_allowed'],
    [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      'session_absolute_expired',
    ],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED, 'rt_reuse_detected'],
  ])('code %s → %s', (code, metric) => {
    expect(authMetricForResponseCode(code)).toBe(metric)
  })

  it('非 4012x 的错误码不产生指标（不把普通 40101/40000 计入 auth 档位）', () => {
    expect(authMetricForResponseCode(WalnutAdminConstAppResponseCode.UNAUTHORIZED)).toBeNull()
    expect(authMetricForResponseCode(WalnutAdminConstAppResponseCode.BAD_REQUEST)).toBeNull()
    expect(authMetricForResponseCode(undefined)).toBeNull()
  })
})

describe('formatAuthMetricLine：结构化行与敏感字段过滤', () => {
  it('行以 [AuthMetrics] 开头并带枚举事件名', () => {
    const line = formatAuthMetricLine('client_mismatch', { code: 40121, path: '/auth/refresh' })

    expect(line.startsWith('[AuthMetrics] client_mismatch ')).toBe(true)
    expect(line).toContain('"code":40121')
  })

  it.each(['jti', 'refreshToken', 'accessToken', 'sessionKey', 'password', 'secret', 'verifyCode'])(
    '%s 原值被替换成 [redacted]',
    (key) => {
      const line = formatAuthMetricLine('rt_reuse_detected', { [key]: 'raw-sensitive-value' })

      expect(line).not.toContain('raw-sensitive-value')
      expect(line).toContain('[redacted]')
    },
  )

  it('嵌套对象 / 数组不展开（防止把整条请求体带进日志）', () => {
    const line = formatAuthMetricLine('client_mismatch', {
      code: 40121,
      nested: { jti: 'abc' },
      list: ['a', 'b'],
    })

    expect(line).not.toContain('abc')
    expect(line).toContain('[omitted]')
  })
})

describe('normalizeAuthMetricPath：路径标签低基数（P2-3）', () => {
  it('命中路由时优先用路由模板（带 :sid），不暴露真实 ID', () => {
    expect(
      normalizeAuthMetricPath({
        path: '/w/v1/auth/sessions/11111111-1111-4111-8111-111111111111',
        url: '/w/v1/auth/sessions/11111111-1111-4111-8111-111111111111?x=1',
        route: { path: '/auth/sessions/:sid' },
      }),
    ).toBe('/auth/sessions/:sid')

    expect(
      normalizeAuthMetricPath({
        baseUrl: '/w/v1',
        path: '/w/v1/auth/sessions/aa',
        route: { path: '/auth/sessions/:sid' },
      }),
    ).toBe('/w/v1/auth/sessions/:sid')
  })

  it('未命中路由时归一 UUID / 32 位 hex / 纯数字 / 长随机段为 :id，并剥离 query', () => {
    expect(
      normalizeAuthMetricPath({
        path: '/w/v1/auth/sessions/11111111-1111-4111-8111-111111111111',
      }),
    ).toBe('/w/v1/auth/sessions/:id')
    expect(
      normalizeAuthMetricPath({
        url: '/w/v1/auth/sessions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?foo=bar',
      }),
    ).toBe('/w/v1/auth/sessions/:id')
    expect(normalizeAuthMetricPath({ path: '/w/v1/system/user/42/detail' })).toBe(
      '/w/v1/system/user/:id/detail',
    )
    expect(normalizeAuthMetricPath({ path: '/w/v1/auth/refresh?token=secret' })).toBe(
      '/w/v1/auth/refresh',
    )
  })

  it('过滤器日志行写归一后的 path（不含原始 sid / query）', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    vi.spyOn(I18nContext, 'current').mockReturnValue({ t: (key: string) => key } as never)

    try {
      const request = {
        ...createRequest(),
        path: '/w/v1/auth/sessions/11111111-1111-4111-8111-111111111111',
        url: '/w/v1/auth/sessions/11111111-1111-4111-8111-111111111111?token=raw-secret',
        route: { path: '/auth/sessions/:sid' },
      }
      const { host } = createHost(request)
      const filter = createFilter()

      await filter.catch(new WalnutAdminExceptionClientMismatch(), host)

      const line = String(warn.mock.calls.at(-1)?.[0] ?? '')
      expect(line).toContain('"path":"/auth/sessions/:sid"')
      expect(line).not.toContain('11111111-1111-4111-8111-111111111111')
      expect(line).not.toContain('raw-secret')
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('指标计数器 AuthResponseMetricsCounter：进程内计数基线', () => {
  it('按事件累加并给出 total', () => {
    const counter = new AuthResponseMetricsCounter()

    counter.increment('authz_version_stale')
    counter.increment('authz_version_stale')
    counter.increment('rt_reuse_detected')

    expect(counter.getSnapshot()).toEqual({
      total: 3,
      byMetric: { authz_version_stale: 2, rt_reuse_detected: 1 },
    })
  })

  it('reset 清空既有计数', () => {
    const counter = new AuthResponseMetricsCounter()
    counter.increment('client_mismatch')
    counter.reset()

    expect(counter.getSnapshot()).toEqual({ total: 0, byMetric: {} })
  })
})

describe('全局异常过滤器：受控拒绝自动进基线', () => {
  let loggerWarn: ReturnType<typeof vi.spyOn>
  let warnLines: string[]

  beforeEach(() => {
    resetAuthResponseMetrics()
    warnLines = []
    loggerWarn = vi.spyOn(Logger.prototype, 'warn').mockImplementation((message?: unknown) => {
      warnLines.push(String(message))
    })
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    vi.spyOn(I18nContext, 'current').mockReturnValue({ t: (key: string) => key } as never)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    [new WalnutAdminExceptionAuthzVersionStale(), 'authz_version_stale'],
    [new WalnutAdminExceptionClientMismatch(), 'client_mismatch'],
    [new WalnutAdminExceptionClientNotAllowed(), 'client_not_allowed'],
    [new WalnutAdminExceptionSessionAbsoluteExpired(), 'session_absolute_expired'],
    [new WalnutAdminExceptionRefreshTokenReuseDetected(), 'rt_reuse_detected'],
  ])('%s → 计数 +1 且 warn 行含 [AuthMetrics]', async (exception, metric) => {
    const filter = createFilter()
    const { host } = createHost(createRequest())

    await filter.catch(exception, host)

    expect(authResponseMetrics.getSnapshot().byMetric[metric]).toBe(1)
    expect(loggerWarn).toHaveBeenCalledWith(expect.stringContaining(`[AuthMetrics] ${metric}`))
  })

  it('日志行不含任何 token / jti 原文（拒绝点只传请求元数据）', async () => {
    const filter = createFilter()
    const { host } = createHost(createRequest())

    await filter.catch(new WalnutAdminExceptionRefreshTokenReuseDetected(), host)

    const lines = warnLines.join('\n')
    expect(lines).toContain('[AuthMetrics] rt_reuse_detected')
    expect(lines).not.toMatch(/jti=/)
    expect(lines).not.toMatch(/ey[\w-]{8,}/)
  })
})
