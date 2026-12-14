import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionServiceUnavailable,
  WalnutAdminExceptionServiceUnavailableDependencyDown,
} from '@walnut-server/exceptions/base/503'
import {
  WalnutAdminExceptionWechatCodeInvalid,
  WalnutAdminExceptionWechatUpstreamRejected,
} from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { IWechatHttpRequest, IWechatHttpResponse, WechatApiService } from '../wechat-api.service'

/**
 * 微信服务端 API 客户端：错误映射 / stable_token 缓存 / 手机号 watermark / 脱敏。
 *
 * 全部经 fake HTTP 端口驱动，不发真实请求；secret 用假的，断言日志与异常文案
 * 不含 secret / code / session_key。
 */

const CONFIG = {
  appId: 'wx-test-appid',
  secret: 'fake-secret-DO-NOT-LOG',
  apiBaseUrl: 'http://stub.wechat',
  timeoutMs: 1200,
}

function makeConfigService(overrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn((key: string) => {
      if (key === 'auth.wechat') return { ...CONFIG, ...overrides }
      return undefined
    }),
  }
}

function makeCache() {
  const store = new Map<string, unknown>()
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown, _options: { ttl: number }) => {
      store.set(key, value)
    }),
    del: vi.fn(async (key: string) => {
      const value = store.get(key) ?? null
      store.delete(key)
      return value
    }),
  }
}

function makeLogger() {
  return {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }
}

type Handler = (request: IWechatHttpRequest) => IWechatHttpResponse | Promise<IWechatHttpResponse>

function makeService(handler: Handler, configOverrides: Record<string, unknown> = {}) {
  const calls: IWechatHttpRequest[] = []
  const http = {
    request: vi.fn(async (request: IWechatHttpRequest) => {
      calls.push(request)
      return handler(request)
    }),
  }
  const cache = makeCache()
  const logger = makeLogger()
  const service = new WechatApiService(
    http,
    makeConfigService(configOverrides) as never,
    cache as never,
    logger as never,
  )
  return { service, calls, cache, logger, http }
}

function tokenResponse(accessToken = 'stub-access-token') {
  return { status: 200, data: { access_token: accessToken, expires_in: 7200 } }
}

function phoneResponse(overrides: Record<string, unknown> = {}) {
  return {
    status: 200,
    data: {
      errcode: 0,
      errmsg: 'ok',
      phone_info: {
        phoneNumber: '13800138000',
        purePhoneNumber: '13800138000',
        countryCode: '86',
        watermark: { timestamp: 1767225600, appid: CONFIG.appId },
        ...overrides,
      },
    },
  }
}

/** 递归收集 logger 的实参文本（断言脱敏） */
function loggerText(logger: ReturnType<typeof makeLogger>): string {
  return [logger.log, logger.warn, logger.error, logger.debug]
    .flatMap((fn) => fn.mock.calls)
    .flat()
    .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
    .join('\n')
}

describe('wechatApiService：配置守卫', () => {
  it('appId / secret 缺失 → 50301（通道不可用），不发请求', async () => {
    for (const overrides of [{ appId: undefined }, { secret: undefined }]) {
      const { service, calls } = makeService(() => tokenResponse(), overrides)
      await expect(service.code2Session('code-1')).rejects.toBeInstanceOf(
        WalnutAdminExceptionServiceUnavailable,
      )
      expect(calls).toHaveLength(0)
    }
  })
})

describe('wechatApiService.code2Session', () => {
  it('成功：返回 openid/unionid，结果对象里没有 session_key', async () => {
    const { service, calls, logger } = makeService(() => ({
      status: 200,
      data: { openid: 'openid-1', session_key: 'SESSION-KEY-SECRET', unionid: 'union-1' },
    }))

    const result = await service.code2Session('login-code-1')

    expect(result).toEqual({ openid: 'openid-1', unionid: 'union-1' })
    expect(Object.keys(result)).not.toContain('session_key')
    expect(calls[0]?.url).toBe('http://stub.wechat/sns/jscode2session')
    expect(calls[0]?.params).toMatchObject({
      appid: CONFIG.appId,
      secret: CONFIG.secret,
      js_code: 'login-code-1',
      grant_type: 'authorization_code',
    })
    // session_key / code / secret 不进日志
    const text = loggerText(logger)
    expect(text).not.toContain('SESSION-KEY-SECRET')
    expect(text).not.toContain('login-code-1')
    expect(text).not.toContain(CONFIG.secret)
  })

  it.each([
    [40029, WalnutAdminExceptionWechatCodeInvalid],
    [40163, WalnutAdminExceptionWechatCodeInvalid],
    [40226, WalnutAdminExceptionWechatUpstreamRejected],
  ])('errcode %i → 对应内部异常', async (errcode, ExceptionClass) => {
    const { service } = makeService(() => ({
      status: 200,
      data: { errcode, errmsg: 'upstream says no' },
    }))
    await expect(service.code2Session('code-1')).rejects.toBeInstanceOf(ExceptionClass)
  })

  it('errcode -1 → 50302（上游繁忙，客户端退避重试）', async () => {
    const { service } = makeService(() => ({ status: 200, data: { errcode: -1, errmsg: 'busy' } }))
    await expect(service.code2Session('code-1')).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
  })

  it('errcode 45011 → 42901，meta 带 retryAfter（秒）', async () => {
    const { service } = makeService(() => ({
      status: 200,
      data: { errcode: 45011, errmsg: 'rate limit' },
    }))
    try {
      await service.code2Session('code-1')
      expect.fail('should throw')
    } catch (error) {
      expect(error).toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)
      const response = (error as WalnutAdminExceptionTooManyRequestsRateLimited).getResponse() as {
        meta?: { retryAfter?: number }
      }
      expect(response.meta?.retryAfter).toBe(60)
    }
  })

  it('超时 / HTTP 500 / 非 JSON / 缺 openid → 50302，错误文案不含 secret / code', async () => {
    const cases: Handler[] = [
      async () =>
        Promise.reject(
          Object.assign(new Error('timeout of 1200ms exceeded'), { code: 'ECONNABORTED' }),
        ),
      () => ({ status: 500, data: { errmsg: 'internal' } }),
      () => ({ status: 200, data: '<html>not json</html>' }),
      () => ({ status: 200, data: { unionid: 'u' } }),
    ]

    for (const handler of cases) {
      const { service, logger } = makeService(handler)
      try {
        await service.code2Session('super-secret-code')
        expect.fail('should throw')
      } catch (error) {
        expect(error).toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
        const text = `${(error as Error).message} ${JSON.stringify(error)}`
        expect(text).not.toContain(CONFIG.secret)
        expect(text).not.toContain('super-secret-code')
      }
      const text = loggerText(logger)
      expect(text).not.toContain(CONFIG.secret)
      expect(text).not.toContain('super-secret-code')
    }
  })

  it('失败日志只打 method + pathname：query / hash 里的 secret、js_code 不进入日志', async () => {
    // 故意构造带 query + hash 的 base URL（调用方违约的形态）：日志仍只能出现 pathname。
    const leakyBase = 'http://stub.wechat/base?access_token=LEAK-TOKEN&js_code=LEAK-CODE#frag'
    const cases: Handler[] = [
      async () =>
        Promise.reject(
          Object.assign(new Error('timeout of 1200ms exceeded'), { code: 'ECONNABORTED' }),
        ),
      () => ({ status: 500, data: { errmsg: 'internal' } }),
    ]

    for (const handler of cases) {
      const { service, logger } = makeService(handler, { apiBaseUrl: leakyBase })
      await expect(service.code2Session('login-code-1')).rejects.toBeInstanceOf(
        WalnutAdminExceptionServiceUnavailableDependencyDown,
      )

      const text = loggerText(logger)
      expect(text).toContain('method=GET')
      expect(text).toContain('pathname=/base')
      expect(text).not.toContain('LEAK-TOKEN')
      expect(text).not.toContain('LEAK-CODE')
      expect(text).not.toContain('access_token')
      expect(text).not.toContain('js_code')
    }
  })
})

describe('wechatApiService.getAccessToken（stable_token）', () => {
  it('成功：缓存 access_token，TTL = expires_in - 300', async () => {
    const { service, calls, cache } = makeService(() => tokenResponse())
    const token = await service.getAccessToken()

    expect(token).toBe('stub-access-token')
    expect(calls[0]?.url).toBe('http://stub.wechat/cgi-bin/stable_token')
    expect(calls[0]?.body).toMatchObject({
      grant_type: 'client_credential',
      appid: CONFIG.appId,
      secret: CONFIG.secret,
      force_refresh: false,
    })
    const cacheCall = cache.set.mock.calls[0]
    expect(cacheCall?.[1]).toBe('stub-access-token')
    expect((cacheCall?.[2] as { ttl: number }).ttl).toBe(7200 - 300)
  })

  it('缓存命中：不重复请求', async () => {
    const { service, calls } = makeService(() => tokenResponse())
    await service.getAccessToken()
    await service.getAccessToken()
    expect(calls).toHaveLength(1)
  })

  it.each([40001, 42001, 40125, 41002])(
    'stable_token errcode %i → 50302（凭据错误，不暴露 secret）',
    async (errcode) => {
      const { service, logger } = makeService(() => ({
        status: 200,
        data: { errcode, errmsg: 'invalid credential' },
      }))
      await expect(service.getAccessToken()).rejects.toBeInstanceOf(
        WalnutAdminExceptionServiceUnavailableDependencyDown,
      )
      expect(loggerText(logger)).not.toContain(CONFIG.secret)
      expect(loggerText(logger)).toContain(String(errcode))
    },
  )
})

describe('wechatApiService.getPhoneNumber', () => {
  it('成功：解析 phone_info，并校验 watermark.appid', async () => {
    const { service } = makeService((request) =>
      request.url.includes('stable_token') ? tokenResponse() : phoneResponse(),
    )

    const phone = await service.getPhoneNumber('phone-code-1', 'openid-1')

    expect(phone).toEqual({
      phoneNumber: '13800138000',
      purePhoneNumber: '13800138000',
      countryCode: '86',
    })
  })

  it('请求带 access_token 与可选 openid（微信校验 code 与 openid 绑定）', async () => {
    const { service, calls } = makeService((request) =>
      request.url.includes('stable_token') ? tokenResponse() : phoneResponse(),
    )
    await service.getPhoneNumber('phone-code-1', 'openid-1')

    const phoneCall = calls.find((call) => call.url.includes('getuserphonenumber'))
    expect(phoneCall?.url).toBe('http://stub.wechat/wxa/business/getuserphonenumber')
    expect(phoneCall?.params).toMatchObject({ access_token: 'stub-access-token' })
    expect(phoneCall?.body).toEqual({ code: 'phone-code-1', openid: 'openid-1' })
  })

  it('watermark.appid 不匹配 → 40132（不返回手机号，不建号）', async () => {
    const { service } = makeService((request) =>
      request.url.includes('stable_token')
        ? tokenResponse()
        : phoneResponse({ watermark: { timestamp: 1767225600, appid: 'another-appid' } }),
    )

    await expect(service.getPhoneNumber('phone-code-1', 'openid-1')).rejects.toBeInstanceOf(
      WalnutAdminExceptionWechatUpstreamRejected,
    )
  })

  it('40029 → 40131；45011 → 42901', async () => {
    const make = (errcode: number) =>
      makeService((request) =>
        request.url.includes('stable_token')
          ? tokenResponse()
          : { status: 200, data: { errcode, errmsg: 'no' } },
      ).service

    await expect(make(40029).getPhoneNumber('c', 'o')).rejects.toBeInstanceOf(
      WalnutAdminExceptionWechatCodeInvalid,
    )
    await expect(make(45011).getPhoneNumber('c', 'o')).rejects.toBeInstanceOf(
      WalnutAdminExceptionTooManyRequestsRateLimited,
    )
  })

  it('40001 → 丢弃缓存 token、重新 stable_token 后重试一次成功', async () => {
    let phoneAttempts = 0
    const { service, calls, cache } = makeService((request) => {
      if (request.url.includes('stable_token')) {
        const nth = calls.filter((call) => call.url.includes('stable_token')).length
        return tokenResponse(nth === 1 ? 'token-old' : 'token-new')
      }
      phoneAttempts += 1
      return phoneAttempts === 1
        ? { status: 200, data: { errcode: 40001, errmsg: 'invalid credential' } }
        : phoneResponse()
    })

    const phone = await service.getPhoneNumber('phone-code-1')

    expect(phone.phoneNumber).toBe('13800138000')
    expect(calls.filter((call) => call.url.includes('stable_token'))).toHaveLength(2)
    expect(calls.filter((call) => call.url.includes('getuserphonenumber'))).toHaveLength(2)
    expect(cache.del).toHaveBeenCalled()
  })

  it('40001 重试后仍失败 → 50302（不死循环刷新）', async () => {
    const { service, calls } = makeService((request) =>
      request.url.includes('stable_token')
        ? tokenResponse()
        : { status: 200, data: { errcode: 40001, errmsg: 'invalid credential' } },
    )

    await expect(service.getPhoneNumber('c')).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
    expect(calls.filter((call) => call.url.includes('stable_token'))).toHaveLength(2)
    expect(calls.filter((call) => call.url.includes('getuserphonenumber'))).toHaveLength(2)
  })

  it('40013（appid 配置错误）→ 50302，日志只记 errcode 与 errmsg 摘要', async () => {
    const { service, logger } = makeService((request) =>
      request.url.includes('stable_token')
        ? tokenResponse()
        : { status: 200, data: { errcode: 40013, errmsg: 'invalid appid' } },
    )

    await expect(service.getPhoneNumber('c')).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
    const text = loggerText(logger)
    expect(text).toContain('40013')
    expect(text).not.toContain('invalid appid')
  })
})

/**
 * 响应字段命名防护：微信返回 snake_case；DTO 层用 camelCase。
 * 这里钉住 phone_info 的 watermark 校验不依赖字段顺序 / 额外字段。
 */
describe('wechatApiService：phone_info 解析容错', () => {
  it('watermark 缺失 → 40132（宁可拒绝也不返回未验来源的手机号）', async () => {
    const { service } = makeService((request) =>
      request.url.includes('stable_token')
        ? tokenResponse()
        : {
            status: 200,
            data: {
              errcode: 0,
              phone_info: {
                phoneNumber: '13800138000',
                purePhoneNumber: '13800138000',
                countryCode: '86',
              },
            },
          },
    )

    await expect(service.getPhoneNumber('c')).rejects.toBeInstanceOf(
      WalnutAdminExceptionWechatUpstreamRejected,
    )
  })
})
