import { Buffer } from 'node:buffer'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { extractWalnutAdminRiskIdentifier } from '@walnut-server/utils'
import { ClientTypeHeader, DefaultClientType } from '@walnut/contract'
import { I18nContext } from 'nestjs-i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SysLogAuthSharedService } from '../log.auth.shared.service'

/**
 * 审计的 clientType 必须优先取**服务端已签出的 AT payload**（`request.user.ct`），
 * 只有匿名 / 登录失败（没有 AT）时才回落到客户端声明（header → body → 默认端）。
 *
 * 攻击/漂移面：登录时声明 `admin-desktop`、实际 RT 行/AT 是 `admin-web`，旧实现会把
 * 审计写成声明端，与 AT/会话/RT 三方不一致。
 */

function createService() {
  const create = vi.fn(async (dto: Record<string, unknown>) => dto)
  const collect = vi.fn(async (_payload: { identifier?: string }) => undefined)
  const service = new SysLogAuthSharedService(
    {} as never,
    { create } as never,
    { getLocationFromBaidu: async () => 'loc' } as never,
    { collect },
  )

  return { service, create, collect }
}

function makeRequest(overrides: Record<string, unknown> = {}): IWalnutAdminExpressRequest {
  return {
    headers: {},
    body: {},
    realIp: '203.0.113.10',
    os: 'linux',
    browser: 'chrome',
    ...overrides,
  } as unknown as IWalnutAdminExpressRequest
}

async function readRecordedClientType(request: IWalnutAdminExpressRequest) {
  const { service, create } = createService()

  await service.recordAuth({
    request,
    authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
    identifier: 'alice@example.com',
    deviceId: 'd1_spec',
    success: true,
  })

  return create.mock.calls[0]?.[0] as {
    clientType: string
    realm: string
  }
}

beforeEach(() => {
  vi.spyOn(I18nContext, 'current').mockReturnValue({ t: (key: string) => key } as never)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('sysLogAuthSharedService.recordAuth：审计 clientType 取 AT ct', () => {
  it('声明 admin-desktop + AT ct=admin-web → 审计落 admin-web（服务端权威值）', async () => {
    const record = await readRecordedClientType(
      makeRequest({
        headers: { [ClientTypeHeader]: 'admin-desktop' },
        body: { clientType: 'admin-desktop' },
        user: { userId: 'u1', ct: 'admin-web', realm: 'admin' },
      }),
    )

    expect(record).toMatchObject({ clientType: 'admin-web', realm: 'admin' })
  })

  it('匿名 / 登录失败（无 request.user）→ 回落声明端', async () => {
    const record = await readRecordedClientType(
      makeRequest({
        headers: { [ClientTypeHeader]: 'admin-desktop' },
      }),
    )

    expect(record).toMatchObject({ clientType: 'admin-desktop', realm: 'admin' })
  })

  it('passport 失败把 request.user 置 false → 仍按声明端，不抛错', async () => {
    const request = makeRequest({
      headers: { [ClientTypeHeader]: 'admin-desktop' },
    })
    ;(request as unknown as { user: false }).user = false

    const record = await readRecordedClientType(request)

    expect(record).toMatchObject({ clientType: 'admin-desktop' })
  })

  it('旧 AT 没有 ct → 回落声明端（滚动升级窗口）', async () => {
    const record = await readRecordedClientType(
      makeRequest({
        headers: { [ClientTypeHeader]: 'admin-desktop' },
        user: { userId: 'u1', realm: 'admin' },
      }),
    )

    expect(record).toMatchObject({ clientType: 'admin-desktop' })
  })

  it('完全未声明且无 AT → 默认 admin-web', async () => {
    const record = await readRecordedClientType(makeRequest())

    expect(record).toMatchObject({ clientType: DefaultClientType })
  })
})

describe('sysLogAuthSharedService.recordAuth：R3-B0 登录尝试指标', () => {
  function createMetricService() {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const create = vi.fn(async (dto: Record<string, unknown>) => dto)
    const collect = vi.fn(async () => undefined)
    const service = new SysLogAuthSharedService(
      {} as never,
      { create } as never,
      { getLocationFromBaidu: async () => 'loc' } as never,
      { collect },
      authMetrics,
    )
    return { service, metricsService, create, collect }
  }

  async function readValue(metricsService: MetricsService) {
    const metric = metricsService.getRegistry().getSingleMetric(AUTH_METRIC_NAMES.loginAttempts)
    const data = (await metric?.get()) as {
      values: Array<{ labels: Record<string, string>; value: number }>
    }
    return data.values
  }

  it('成功登录：method + realm + client_type + result 来自服务端权威值', async () => {
    const { service, metricsService } = createMetricService()

    await service.recordAuth({
      request: makeRequest({
        headers: { [ClientTypeHeader]: 'admin-desktop' },
        user: { userId: 'u1', ct: 'admin-web', realm: 'admin' },
      }),
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: true,
    })

    expect(await readValue(metricsService)).toEqual([
      {
        labels: {
          method: 'opaque',
          realm: 'admin',
          client_type: 'admin-web',
          result: 'success',
        },
        value: 1,
      },
    ])
  })

  it('同一请求被 guard + interceptor 各记一次失败 → 指标只计一次（不双计）', async () => {
    const { service, metricsService } = createMetricService()
    const request = makeRequest({
      user: { userId: 'u1', realm: 'admin' },
    })

    await service.recordAuth({
      request,
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: false,
    })
    await service.recordAuth({
      request,
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: false,
    })

    expect(await readValue(metricsService)).toEqual([
      {
        labels: {
          method: 'opaque',
          realm: 'admin',
          client_type: 'admin-web',
          result: 'failure',
        },
        value: 1,
      },
    ])
  })

  it('otp 的 method 用动态解析后的 otp_email / otp_phone', async () => {
    const { service, metricsService } = createMetricService()

    await service.recordAuth({
      request: makeRequest({ body: { type: 'email' } }),
      authType: WalnutAdminConstDecoratorLogAuthType.OTP,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: false,
    })

    const values = await readValue(metricsService)
    expect(values[0]?.labels.method).toBe('emailAddress')
  })

  /**
   * OAuth 回调在 handler 内 catch 业务失败、仍返回 200 结果页 —— interceptor 的
   * `tap.next` 只看 handler 是否正常返回，会按 success 记一次。handler 在 catch 里
   * 打请求级失败标记后，这条**后到的 success 必须按 failure 计**（审计同步纠正）。
   */
  it('请求级失败标记：OAuth handler 内 catch 后的 success 记录按 failure 计', async () => {
    const { service, metricsService, create, collect } = createMetricService()
    const request = makeRequest({ user: { userId: 'u1', realm: 'admin' } })

    service.markAuthLogFailure(request, 'business.auth.authFailed')
    await service.recordAuth({
      request,
      authType: WalnutAdminConstDecoratorLogAuthType.OAUTH_GITHUB,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: true,
    })

    expect(await readValue(metricsService)).toEqual([
      {
        labels: {
          method: 'github',
          realm: 'admin',
          client_type: 'admin-web',
          result: 'failure',
        },
        value: 1,
      },
    ])
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      success: false,
      msg: 'business.auth.authFailed',
    })
    // 失败风控已由 handler 显式采集 —— 标记命中时不再重复扣一次
    expect(collect).not.toHaveBeenCalled()
  })

  /**
   * 地理查询是**旁路**：AK 缺失 / 百度 API 异常时 `getLocationFromBaidu` 抛 50302。
   * 指标必须在查询之前计，异常也不能把审计与风控一起带走（登录样本静默归零）。
   */
  it('地理查询抛 50302：成功登录仍计 success，审计落库且 location=null', async () => {
    const metricsService = new MetricsService()
    const create = vi.fn(async (dto: Record<string, unknown>) => dto)
    const service = new SysLogAuthSharedService(
      {} as never,
      { create } as never,
      {
        getLocationFromBaidu: async () => {
          throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
        },
      } as never,
      { collect: vi.fn(async () => undefined) },
      new AuthMetricsService(metricsService),
    )

    await service.recordAuth({
      request: makeRequest(),
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: true,
    })

    expect(await readValue(metricsService)).toEqual([
      {
        labels: {
          method: 'opaque',
          realm: 'admin',
          client_type: 'admin-web',
          result: 'success',
        },
        value: 1,
      },
    ])
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toMatchObject({ location: null, success: true })
  })

  it('地理查询抛 50302：失败登录仍计 failure，且失败风控照常收集', async () => {
    const metricsService = new MetricsService()
    const collect = vi.fn(async () => undefined)
    const service = new SysLogAuthSharedService(
      {} as never,
      { create: vi.fn(async (dto: Record<string, unknown>) => dto) } as never,
      {
        getLocationFromBaidu: async () => {
          throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
        },
      } as never,
      { collect },
      new AuthMetricsService(metricsService),
    )

    await service.recordAuth({
      request: makeRequest(),
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: 'alice@example.com',
      deviceId: 'd1_spec',
      success: false,
    })

    expect(await readValue(metricsService)).toEqual([
      {
        labels: {
          method: 'opaque',
          realm: 'admin',
          client_type: 'admin-web',
          result: 'failure',
        },
        value: 1,
      },
    ])
    expect(collect).toHaveBeenCalledTimes(1)
  })
})

describe('sysLogAuthSharedService.recordAuth：Google 失败风控标识命名空间（REV-ARCH-16）', () => {
  function fakeIdToken(payload: Record<string, unknown>): string {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
    return `${encode({ alg: 'RS256' })}.${encode(payload)}.signature`
  }

  it('google 登录失败：collect 用 google:<sub>（与 RiskGuard 查询同键），审计 identifier 保持邮箱', async () => {
    const { service, create, collect } = createService()
    const credential = fakeIdToken({ sub: 'google-sub-parity', email: 'g@example.com' })
    const request = makeRequest({
      body: { credential },
      identifier: 'g@example.com',
    })

    await service.recordAuth({
      request,
      authType: WalnutAdminConstDecoratorLogAuthType.OAUTH_GOOGLE_FED_CM,
      identifier: 'g@example.com',
      deviceId: 'd1_spec',
      success: false,
    })

    expect(create.mock.calls[0]?.[0]).toMatchObject({ identifier: 'g@example.com' })
    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'google:google-sub-parity' }),
    )
    // 原始 id_token / 邮箱都不进入风控键命名空间；与 RiskGuard 查询共用同一提取函数
    const collected = collect.mock.calls[0]?.[0]
    expect(collected?.identifier).toBe(extractWalnutAdminRiskIdentifier({ credential }))
    expect(collected?.identifier).not.toContain(credential)
    expect(collected?.identifier).not.toContain('g@example.com')
  })
})
