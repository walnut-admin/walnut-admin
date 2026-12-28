import { Logger } from '@nestjs/common'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import {
  ClientType,
  ClientTypeList,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  LoginChannel,
} from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * auth_client_policy 读取与逐字段优先级。
 *
 * 判据：行值 > 内置默认；`NULL` = 继承；行值非法时回落并标 `invalid`。
 * 策略键只有 clientType 一维。表缺失或查询异常**不阻断登录**（回落默认并记 error），
 * 但 `readFailed` 由调用方收敛为 40122；`AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*`
 * env 兜底层已移除，`vi.stubEnv` 仅用于证明遗留 env 会被忽略。
 */

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function makeService(
  options: {
    row?: Record<string, unknown> | null
    rows?: Array<Record<string, unknown>>
    throwOnRead?: boolean
    metrics?: AuthMetricsService
  } = {},
) {
  const config = { 'auth.client.reuseGraceSeconds': 10 } as Record<string, unknown>
  const allRows = options.rows ?? (options.row ? [options.row] : [])
  const repo = {
    findByClientType: async (clientType: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return allRows.find((row) => row.clientType === clientType) ?? null
    },
    findAllRows: async () => allRows,
  }
  return new AuthClientPolicyService(
    { get: (key: string) => config[key] } as never,
    repo as never,
    options.metrics,
  )
}

/** 策略行工厂：只填需要区分的字段 */
function policyRow(patch: Record<string, unknown>) {
  return {
    clientType: 'admin-web',
    allowConcurrent: null,
    shareToken: null,
    maxSessions: null,
    onNewLogin: null,
    replaceScope: null,
    absoluteTtlSeconds: null,
    requireDevice: null,
    requireSign: null,
    requireCap: null,
    requireMfa: null,
    allowedLoginChannels: null,
    requireMfaSetup: null,
    status: true,
    version: 1,
    updatedAt: new Date('2026-12-12T00:00:00.000Z'),
    ...patch,
  }
}

describe('authClientPolicyService：逐字段优先级（row > default）', () => {
  it('无 DB 行 → 内置默认，sources 全 default', async () => {
    const service = makeService()
    const resolved = await service.resolveWithSources(ClientType.ADMIN_WEB)

    expect(resolved.policy).toEqual(createDefaultClientPolicy(ClientType.ADMIN_WEB))
    expect(Object.values(resolved.sources).every((source) => source === 'default')).toBe(true)
    expect(resolved.raw).toBeNull()
    expect(resolved.version).toBe(0)
    expect(resolved.updatedAt).toBeNull()
  })

  it('行内显式值优先于默认，sources 全 row', async () => {
    const service = makeService({
      row: policyRow({
        clientType: 'admin-web',
        allowConcurrent: false,
        shareToken: true,
        maxSessions: 9,
        onNewLogin: 'reject',
        replaceScope: 'all_clients',
        absoluteTtlSeconds: 3600,
        requireDevice: false,
        requireSign: false,
        requireCap: false,
        requireMfa: true,
        requireMfaSetup: true,
        allowedLoginChannels: ['otp'],
      }),
    })
    const resolved = await service.resolveWithSources(ClientType.ADMIN_WEB)

    expect(resolved.policy).toMatchObject({
      clientType: 'admin-web',
      allowConcurrent: false,
      shareToken: true,
      maxSessions: 9,
      onNewLogin: 'reject',
      replaceScope: 'all_clients',
      absoluteTtlSeconds: 3600,
      requireDevice: false,
      requireSign: false,
      requireCap: false,
      requireMfa: true,
      requireMfaSetup: true,
      allowedLoginChannels: ['otp'],
      status: true,
    })
    expect(Object.values(resolved.sources).every((source) => source === 'row')).toBe(true)
    expect(resolved.version).toBe(1)
    expect(resolved.updatedAt).toEqual(new Date('2026-12-12T00:00:00.000Z'))
  })

  it('行存在但字段 NULL → 契约默认继承，source=default', async () => {
    const service = makeService({ row: policyRow({}) })
    const resolved = await service.resolveWithSources(ClientType.ADMIN_WEB)

    expect(resolved.policy).toMatchObject({
      shareToken: false,
      maxSessions: 5,
      absoluteTtlSeconds: null,
      requireMfa: false,
      allowedLoginChannels: createDefaultClientPolicy(ClientType.ADMIN_WEB).allowedLoginChannels,
    })
    expect(resolved.sources.shareToken).toBe('default')
    expect(resolved.sources.absoluteTtlSeconds).toBe('default')
    expect(resolved.sources.maxSessions).toBe('default')
    expect(resolved.raw).not.toBeNull()
  })

  it('遗留 AUTH_CLIENT_* env 全部被忽略', async () => {
    vi.stubEnv('AUTH_CLIENT_ADMIN_WEB_MAX_SESSIONS', '77')
    vi.stubEnv('AUTH_DEFAULT_ABSOLUTE_TTL_WEB', '123')
    const service = makeService()
    const resolved = await service.resolveWithSources(ClientType.ADMIN_WEB)

    expect(resolved.policy.maxSessions).toBe(5)
    expect(service.resolveEffectiveAbsoluteTtl(resolved.policy)).toBe(7 * 24 * 60 * 60)
  })

  it('非法行值 → 回落并标 invalid：maxSessions 101 / TTL 59 / 非法枚举', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      const service = makeService({
        row: policyRow({
          maxSessions: 101,
          absoluteTtlSeconds: 59,
          onNewLogin: 'bogus',
          replaceScope: 'bogus',
        }),
      })
      const resolved = await service.resolveWithSources(ClientType.ADMIN_WEB)

      expect(resolved.policy.maxSessions).toBe(5)
      expect(resolved.policy.absoluteTtlSeconds).toBeNull()
      expect(resolved.policy.onNewLogin).toBe(
        createDefaultClientPolicy(ClientType.ADMIN_WEB).onNewLogin,
      )
      expect(resolved.sources.maxSessions).toBe('invalid')
      expect(resolved.sources.absoluteTtlSeconds).toBe('invalid')
      expect(resolved.sources.onNewLogin).toBe('invalid')
      expect(resolved.sources.replaceScope).toBe('invalid')
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('requireMfa / requireMfaSetup 非法行值 → fail-closed 要求（true）', async () => {
    const service = makeService({ row: policyRow({ requireMfa: 'yes', requireMfaSetup: 1 }) })
    const resolved = await service.resolveWithSources(ClientType.ADMIN_WEB)

    expect(resolved.policy.requireMfa).toBe(true)
    expect(resolved.policy.requireMfaSetup).toBe(true)
    expect(resolved.sources.requireMfa).toBe('invalid')
    expect(resolved.sources.requireMfaSetup).toBe('invalid')
  })

  it('allowedLoginChannels 显式值只能收窄静态默认；非法值 → 空数组（全部关闭）', async () => {
    const narrowed = makeService({
      row: policyRow({ clientType: 'admin-web', allowedLoginChannels: ['wechat'] }),
    })
    const narrowedResolved = await narrowed.resolveWithSources(ClientType.ADMIN_WEB)
    expect(narrowedResolved.policy.allowedLoginChannels).toEqual([])

    const valid = makeService({
      row: policyRow({ clientType: 'admin-web', allowedLoginChannels: ['otp', 'opaque'] }),
    })
    const validResolved = await valid.resolveWithSources(ClientType.ADMIN_WEB)
    expect(validResolved.policy.allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
    ])
    expect(validResolved.sources.allowedLoginChannels).toBe('row')

    const invalid = makeService({
      row: policyRow({ clientType: 'admin-web', allowedLoginChannels: 'otp' }),
    })
    const invalidResolved = await invalid.resolveWithSources(ClientType.ADMIN_WEB)
    expect(invalidResolved.policy.allowedLoginChannels).toEqual([])
    expect(invalidResolved.sources.allowedLoginChannels).toBe('invalid')
  })

  it('表缺失 / 查询异常 → 回落默认，readFailed=true，不抛错', async () => {
    const metricsService = new MetricsService()
    const metrics = new AuthMetricsService(metricsService)
    const service = makeService({ throwOnRead: true, metrics })
    const meta = await service.resolveWithMeta(ClientType.ADMIN_WEB)

    expect(meta.readFailed).toBe(true)
    expect(meta.policy).toEqual(createDefaultClientPolicy(ClientType.ADMIN_WEB))
    expect(meta.source).toBe('default')
    const values = (await metricsService
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.policyCache)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(values.values).toEqual([{ labels: { result: 'error' }, value: 1 }])
  })

  it('status 不继承：无行 = 启用 default；行内 false = row', async () => {
    const noRow = makeService()
    expect((await noRow.resolveWithSources(ClientType.ADMIN_WEB)).policy.status).toBe(true)
    expect((await noRow.resolveWithSources(ClientType.ADMIN_WEB)).sources.status).toBe('default')

    const disabled = makeService({ row: policyRow({ status: false }) })
    const resolved = await disabled.resolveWithSources(ClientType.ADMIN_WEB)
    expect(resolved.policy.status).toBe(false)
    expect(resolved.sources.status).toBe('row')
  })

  it('四端默认都要求 CAP；requireCap=false 行值合法', async () => {
    const service = makeService()
    for (const clientType of ClientTypeList) {
      const policy = await service.resolve(clientType)
      expect(policy.requireCap, clientType).toBe(true)
    }
  })
})

describe('authClientPolicyService：策略键只有 clientType（含默认 TTL）', () => {
  it('按入参 clientType 精确查行：admin-web 行不影响 miniapp', async () => {
    const service = makeService({
      rows: [
        policyRow({ clientType: 'admin-web', maxSessions: 3 }),
        policyRow({ clientType: 'miniapp', maxSessions: 8 }),
      ],
    })

    expect((await service.resolve(ClientType.ADMIN_WEB)).maxSessions).toBe(3)
    expect((await service.resolve(ClientType.MINIAPP)).maxSessions).toBe(8)
    expect((await service.resolve(ClientType.MOBILE_APP)).maxSessions).toBe(5)
  })

  it('绝对上限：行内显式值优先；否则 web / desktop 7 天，miniapp / mobile-app 30 天', async () => {
    const service = makeService()
    const day = 24 * 60 * 60
    expect(
      service.resolveEffectiveAbsoluteTtl({
        ...createDefaultClientPolicy(ClientType.ADMIN_WEB),
        absoluteTtlSeconds: 3600,
      }),
    ).toBe(3600)
    for (const clientType of ClientTypeList) {
      expect(service.resolveEffectiveAbsoluteTtl(createDefaultClientPolicy(clientType))).toBe(
        DefaultAbsoluteTtlSeconds[clientType],
      )
    }
    expect(DefaultAbsoluteTtlSeconds[ClientType.ADMIN_WEB]).toBe(7 * day)
    expect(DefaultAbsoluteTtlSeconds[ClientType.ADMIN_DESKTOP]).toBe(7 * day)
    expect(DefaultAbsoluteTtlSeconds[ClientType.MINIAPP]).toBe(30 * day)
    expect(DefaultAbsoluteTtlSeconds[ClientType.MOBILE_APP]).toBe(30 * day)
  })

  it('isShareTokenAllowed：需 status && shareToken 且读表成功', async () => {
    const enabled = makeService({ row: policyRow({ shareToken: true, status: true }) })
    expect(await enabled.isShareTokenAllowed(ClientType.ADMIN_WEB)).toBe(true)

    const disabled = makeService({ row: policyRow({ shareToken: true, status: false }) })
    expect(await disabled.isShareTokenAllowed(ClientType.ADMIN_WEB)).toBe(false)

    const failed = makeService({ throwOnRead: true })
    expect(await failed.isShareTokenAllowed(ClientType.ADMIN_WEB)).toBe(false)
  })

  it('readFailed 不写入缓存：瞬时 DB 抖动不会把 fail-closed 钉住 60s', async () => {
    let throwNow = true
    const repo = {
      findByClientType: async () => {
        if (throwNow) throw new Error('db down')
        return policyRow({ maxSessions: 2 })
      },
      findAllRows: async () => [],
    }
    const service = new AuthClientPolicyService({ get: () => undefined } as never, repo as never)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const failed = await service.resolveWithMeta(ClientType.ADMIN_WEB)
    expect(failed.readFailed).toBe(true)

    throwNow = false

    const recovered = await service.resolveWithMeta(ClientType.ADMIN_WEB)
    expect(recovered.readFailed).toBe(false)
    expect(recovered.policy.maxSessions).toBe(2)
  })

  it('listEffectivePolicies 按 ClientTypeList 顺序返回四端', async () => {
    const service = makeService()
    const entries = await service.listEffectivePolicies()
    expect(entries.map((entry) => entry.policy.clientType)).toEqual([...ClientTypeList])
    expect(entries).toHaveLength(4)
  })

  it('invalidate(clientType) 只清该端缓存；不传参数清全部', async () => {
    let maxSessions = 5
    const repo = {
      findByClientType: async (clientType: string) => ({
        ...policyRow({ clientType, maxSessions }),
      }),
      findAllRows: async () => [],
    }
    const service = new AuthClientPolicyService({ get: () => undefined } as never, repo as never)

    await expect(service.resolve(ClientType.ADMIN_WEB)).resolves.toMatchObject({ maxSessions: 5 })
    maxSessions = 3
    service.invalidate(ClientType.ADMIN_WEB)
    await expect(service.resolve(ClientType.ADMIN_WEB)).resolves.toMatchObject({ maxSessions: 3 })
    service.invalidate()
    await expect(service.resolve(ClientType.ADMIN_WEB)).resolves.toMatchObject({ maxSessions: 3 })
  })
})
