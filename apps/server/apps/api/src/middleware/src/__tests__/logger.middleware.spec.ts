import type { MockInstance } from 'vitest'
import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoggerMiddleware } from '../logger.middleware'

/**
 * R1-3C-5：全局 `LoggerMiddleware` 的入站日志不得把 query / body 原文落盘。
 * 事故面：OAuth `?code=...&state=...`、微信 `?access_token=...` 与 `js_code` /
 * `phoneCode` / `loginCode` / `bindTicket`；prod 默认键不含这些名字。
 * S3 复验再补 `verifyCode` / `reauthToken` / `resetToken` / `identifier` / `userName`。
 * 钉三件事：url 只记 path（无 `?`）；query / params / body 在非生产也整值脱敏；
 * 非敏感字段保持可读且不记 response body。任一 `LEAK_*` 标记出现在 logger 参数即红。
 */

interface ILoggedPayload {
  type: string
  requestId: string
  request: {
    method: string
    url: string
    ip?: string
    userAgent?: string
    query?: Record<string, unknown>
    params?: Record<string, unknown>
    body?: Record<string, unknown>
  }
  response?: Record<string, unknown>
}

interface ILoggedEvent {
  message: string
  payload: ILoggedPayload
}

const LEAK_MARKERS = [
  'LEAK_QUERY',
  'LEAK_CODE',
  'LEAK_JS',
  'LEAK_PHONE_CODE',
  'LEAK_LOGIN',
  'LEAK_TICKET',
  'LEAK_STATE',
  'LEAK_PASS',
  'LEAK_PARAM_TICKET',
  'LEAK_VERIFY_CODE',
  'LEAK_REAUTH_TOKEN',
  'LEAK_RESET_TOKEN',
  'LEAK_IDENTIFIER',
  'LEAK_USERNAME',
  'LEAK_VERIFIER',
] as const

const WECHAT_LOGIN_PATH = '/w/v1/auth/wechat/login'

/**
 * 每个用例都新建 spy：顶层 `vi.spyOn` 在本仓库的 unit 配置下不会被线程内的
 * Logger 实例命中（实测日志仍然打印），放到 `beforeEach` 才能稳定拦截。
 */
let logSpy: MockInstance<typeof Logger.prototype.log>

beforeEach(() => {
  logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  logSpy.mockRestore()
})

function createRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'request-test-1',
    method: 'POST',
    path: WECHAT_LOGIN_PATH,
    originalUrl: `${WECHAT_LOGIN_PATH}?access_token=LEAK_QUERY&code=LEAK_CODE`,
    query: {
      code: 'LEAK_CODE',
      access_token: 'LEAK_QUERY',
      lang: 'zh-CN',
    },
    params: {
      // query/params/body 同属入站载荷面：ticket 也必须整值脱敏
      ticket: 'LEAK_PARAM_TICKET',
      id: 'user-1',
    },
    body: {
      js_code: 'LEAK_JS',
      phoneCode: 'LEAK_PHONE_CODE',
      loginCode: 'LEAK_LOGIN',
      bindTicket: 'LEAK_TICKET',
      state: 'LEAK_STATE',
      password: 'LEAK_PASS',
      verifyCode: 'LEAK_VERIFY_CODE',
      reauthToken: 'LEAK_REAUTH_TOKEN',
      resetToken: 'LEAK_RESET_TOKEN',
      identifier: 'LEAK_IDENTIFIER',
      userName: 'LEAK_USERNAME',
      verifier: 'LEAK_VERIFIER',
      nickname: 'walnut',
    },
    realIp: '127.0.0.1',
    userAgent: { ua: 'vitest-agent' },
    ...overrides,
  }
}

function createResponse() {
  const finishHandlers: Array<() => void> = []

  const res = {
    statusCode: 200,
    getHeader: vi.fn(() => 12),
    once: vi.fn((event: string, handler: () => void) => {
      if (event === 'finish') finishHandlers.push(handler)
      return res
    }),
  }

  return {
    res,
    flushFinish: () => {
      for (const handler of finishHandlers) handler()
    },
  }
}

function createMiddleware() {
  const sharedBLPathService = { shouldSkip: vi.fn(() => false) }
  const loggerContextService = {
    run: vi.fn((_context: unknown, fn: () => void) => fn()),
  }

  const middleware = new LoggerMiddleware(
    sharedBLPathService as never,
    loggerContextService as never,
  )

  return { middleware, sharedBLPathService, loggerContextService }
}

function invoke(middleware: LoggerMiddleware, request: Record<string, unknown>) {
  const { res, flushFinish } = createResponse()
  const next = vi.fn()

  middleware.use(request as never, res as never, next)

  return { flushFinish, next }
}

function loggedEvents(): ILoggedEvent[] {
  return logSpy.mock.calls.map((call) => ({
    message: String(call[0]),
    payload: call[1] as ILoggedPayload,
  }))
}

function expectNoLeakMarker(): void {
  const serialized = JSON.stringify(logSpy.mock.calls)

  for (const marker of LEAK_MARKERS) {
    expect(serialized, `${marker} 不得出现在 Request Start/End 日志里`).not.toContain(marker)
  }
}

describe('loggerMiddleware 入站日志脱敏（R1-3C-5）', () => {
  it('request start 的 url 只记 path，query 凭据不落盘', () => {
    const { middleware } = createMiddleware()

    invoke(middleware, createRequest())

    const start = loggedEvents().find((event) => event.message === 'Request Start')
    expect(start, '缺少 Request Start 日志').toBeDefined()
    expect(start?.payload.request.url).toBe(WECHAT_LOGIN_PATH)
    expect(start?.payload.request.url).not.toContain('?')
    expectNoLeakMarker()
  })

  it('request end 在非生产环境同样脱敏 query / params / body，且不记 response body', () => {
    const { middleware } = createMiddleware()

    const { flushFinish } = invoke(middleware, createRequest())
    flushFinish()

    const end = loggedEvents().find((event) => event.message === 'Request End')
    expect(end, '缺少 Request End 日志').toBeDefined()

    const { request, response } = end?.payload ?? ({} as ILoggedPayload)

    expect(request.url).toBe(WECHAT_LOGIN_PATH)
    expect(request.query).toEqual({
      code: '[MASKED]',
      access_token: '[MASKED]',
      // 非敏感字段保持可读
      lang: 'zh-CN',
    })
    expect(request.params).toEqual({
      ticket: '[MASKED]',
      id: 'user-1',
    })
    expect(request.body).toEqual({
      js_code: '[MASKED]',
      phoneCode: '[MASKED]',
      loginCode: '[MASKED]',
      bindTicket: '[MASKED]',
      state: '[MASKED]',
      password: '[MASKED]',
      verifyCode: '[MASKED]',
      reauthToken: '[MASKED]',
      resetToken: '[MASKED]',
      identifier: '[MASKED]',
      userName: '[MASKED]',
      verifier: '[MASKED]',
      // 非敏感字段保持可读
      nickname: 'walnut',
    })

    // 不记录 response body：只有状态码与耗时
    expect(response).toEqual({ statusCode: 200, timeMs: 12 })
    expectNoLeakMarker()
  })

  it('path 缺失时回退 originalUrl，但仍剥掉 query', () => {
    const { middleware } = createMiddleware()

    invoke(middleware, createRequest({ path: undefined }))

    const start = loggedEvents().find((event) => event.message === 'Request Start')
    expect(start?.payload.request.url).toBe(WECHAT_LOGIN_PATH)
    expect(start?.payload.request.url).not.toContain('?')
    expectNoLeakMarker()
  })
})
