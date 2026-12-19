import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { LoginChannel } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * auth_client_policy 读取与逐字段优先级（179350）。
 *
 * 判据：行值 > 内置默认（契约 / Policy Center）；`NULL` = 继承；行值非法时回落并标 `invalid`。
 * 表缺失或查询异常**不阻断登录**（回落默认并记 error）。缓存只影响生效延迟，不影响语义。
 * `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` env 兜底层已移除；
 * 用例里的 `vi.stubEnv` 仅用于证明遗留 env 会被忽略。
 */

interface IConfigValues {
  [key: string]: unknown
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function makeService(
  options: {
    config?: IConfigValues
    row?: Record<string, unknown> | null
    rows?: Array<Record<string, unknown>>
    throwOnRead?: boolean
    throwOnRealmRead?: boolean
  } = {},
) {
  const config: IConfigValues = {
    'auth.client.reuseGraceSeconds': 10,
    ...options.config,
  }
  const configService = {
    get: (key: string) => config[key],
  }
  const allRows = options.rows ?? (options.row ? [options.row] : [])
  const repo = {
    findByRealmAndClientType: async (realm: string, clientType: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return allRows.find((row) => row.realm === realm && row.clientType === clientType) ?? null
    },
    findByRealm: async (realm: string) => {
      if (options.throwOnRead === true || options.throwOnRealmRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return allRows.filter((row) => row.realm === realm)
    },
    findAllRows: async () => allRows,
  }

  return new AuthClientPolicyService(configService as never, repo as never)
}

/** 策略行工厂：只填需要区分的字段；version / updatedAt 管理面读腿需要 */
function policyRow(patch: Record<string, unknown>) {
  return {
    realm: 'admin',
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
  it('无 DB 行、无 env → 内置默认，sources 全 default', async () => {
    const service = makeService()
    const resolved = await service.resolveWithSources('admin', 'admin-web')

    expect(resolved.policy).toMatchObject({
      realm: 'admin',
      clientType: 'admin-web',
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 5,
      onNewLogin: 'replace',
      replaceScope: 'same_client',
      absoluteTtlSeconds: null,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      status: true,
    })
    expect(resolved.sources).toEqual({
      allowConcurrent: 'default',
      shareToken: 'default',
      maxSessions: 'default',
      onNewLogin: 'default',
      replaceScope: 'default',
      absoluteTtlSeconds: 'default',
      allowedLoginChannels: 'default',
      requireDevice: 'default',
      requireSign: 'default',
      requireCap: 'default',
      requireMfa: 'default',
      requireMfaSetup: 'default',
      status: 'default',
    })
    expect(resolved).toMatchObject({ version: 0, updatedAt: null, raw: null })
  })

  it('行内显式值优先于默认，sources 全 row', async () => {
    const service = makeService({
      row: policyRow({
        allowConcurrent: false,
        shareToken: true,
        maxSessions: 2,
        onNewLogin: 'replace',
        replaceScope: 'all_clients',
        absoluteTtlSeconds: 3600,
        requireDevice: true,
        requireSign: false,
        requireCap: false,
        requireMfa: true,
      }),
    })

    const resolved = await service.resolveWithSources('admin', 'admin-web')

    expect(resolved.policy).toMatchObject({
      allowConcurrent: false,
      shareToken: true,
      maxSessions: 2,
      onNewLogin: 'replace',
      replaceScope: 'all_clients',
      absoluteTtlSeconds: 3600,
      requireSign: false,
      requireCap: false,
      requireMfa: true,
    })
    expect(resolved.sources).toMatchObject({
      allowConcurrent: 'row',
      shareToken: 'row',
      maxSessions: 'row',
      onNewLogin: 'row',
      replaceScope: 'row',
      absoluteTtlSeconds: 'row',
      requireDevice: 'row',
      requireSign: 'row',
      requireCap: 'row',
      requireMfa: 'row',
      status: 'row',
    })
    expect(resolved).toMatchObject({ version: 1 })
  })

  it('行存在但字段 NULL → 契约默认继承，source=default', async () => {
    const service = makeService({
      row: policyRow({ maxSessions: null, onNewLogin: null, requireMfa: null }),
    })

    const resolved = await service.resolveWithSources('admin', 'admin-web')

    expect(resolved.policy).toMatchObject({
      maxSessions: 5,
      onNewLogin: 'replace',
      replaceScope: 'same_client',
      requireMfa: false,
    })
    expect(resolved.sources).toMatchObject({
      maxSessions: 'default',
      onNewLogin: 'default',
      replaceScope: 'default',
      requireMfa: 'default',
    })
  })

  it('缺行 → 契约默认；遗留 AUTH_CLIENT_* env 全部被忽略', async () => {
    vi.stubEnv('AUTH_CLIENT_MAX_SESSIONS', '12')
    vi.stubEnv('AUTH_CLIENT_ON_NEW_LOGIN', 'replace')
    vi.stubEnv('AUTH_CLIENT_ALLOW_CONCURRENT', '0')
    vi.stubEnv('AUTH_CLIENT_REQUIRE_CAP', 'false')

    const service = makeService()
    const resolved = await service.resolveWithSources('app', 'miniapp')

    expect(resolved.policy).toMatchObject({
      realm: 'app',
      maxSessions: 5,
      onNewLogin: 'replace',
      allowConcurrent: true,
      requireCap: true,
    })
    expect(resolved.sources).toMatchObject({
      maxSessions: 'default',
      onNewLogin: 'default',
      allowConcurrent: 'default',
      requireCap: 'default',
    })
  })

  it('maxSessions 超上限（101）→ 行值非法回落默认，source=invalid', async () => {
    const rowInvalid = await makeService({
      row: policyRow({ maxSessions: 101 }),
    }).resolveWithSources('admin', 'admin-web')

    expect(rowInvalid.policy.maxSessions).toBe(5)
    expect(rowInvalid.sources.maxSessions).toBe('invalid')
  })

  it('maxSessions 上限 100 仍是合法行值（与 contract / DTO 同一边界）', async () => {
    const resolved = await makeService({
      row: policyRow({ maxSessions: 100 }),
    }).resolveWithSources('admin', 'admin-web')

    expect(resolved.policy.maxSessions).toBe(100)
    expect(resolved.sources.maxSessions).toBe('row')
  })

  it('行内 absoluteTtlSeconds 0 / 59（低于 DTO 下限）→ 回落默认，source=invalid', async () => {
    for (const value of [0, 59]) {
      const resolved = await makeService({
        row: policyRow({ absoluteTtlSeconds: value }),
      }).resolveWithSources('admin', 'admin-web')

      expect(resolved.policy.absoluteTtlSeconds, String(value)).toBeNull()
      expect(resolved.sources.absoluteTtlSeconds, String(value)).toBe('invalid')
      await expect(
        makeService({ row: policyRow({ absoluteTtlSeconds: value }) }).resolveAbsoluteTtlSeconds(
          resolved.policy,
        ),
      ).resolves.toBe(7 * 24 * 60 * 60)
    }

    const minValid = await makeService({
      row: policyRow({ absoluteTtlSeconds: 60 }),
    }).resolveWithSources('admin', 'admin-web')
    expect(minValid.policy.absoluteTtlSeconds).toBe(60)
    expect(minValid.sources.absoluteTtlSeconds).toBe('row')
  })

  it('行内非法枚举 → 回落默认，source=invalid', async () => {
    const service = makeService({
      row: policyRow({ onNewLogin: 'destroy-everything', replaceScope: 'galaxy' }),
    })

    const resolved = await service.resolveWithSources('admin', 'admin-web')

    expect(resolved.policy.onNewLogin).toBe('replace')
    expect(resolved.policy.replaceScope).toBe('same_client')
    expect(resolved.sources.onNewLogin).toBe('invalid')
    expect(resolved.sources.replaceScope).toBe('invalid')
  })

  it('行内非法值 → 回落默认并记 invalid（不再读遗留 env）', async () => {
    vi.stubEnv('AUTH_CLIENT_MAX_SESSIONS', '7')

    const service = makeService({ row: policyRow({ maxSessions: 0 }) })
    const resolved = await service.resolveWithSources('admin', 'admin-web')

    expect(resolved.policy.maxSessions).toBe(5)
    expect(resolved.sources.maxSessions).toBe('invalid')
  })

  it('遗留 AUTH_CLIENT_* 脏值不产生 invalid 来源（env 层已移除）', async () => {
    vi.stubEnv('AUTH_CLIENT_MAX_SESSIONS', 'abc')
    vi.stubEnv('AUTH_CLIENT_ON_NEW_LOGIN', 'sometimes')
    vi.stubEnv('AUTH_CLIENT_ALLOW_CONCURRENT', 'FALSE')
    vi.stubEnv('AUTH_CLIENT_SHARE_TOKEN', 'yes')

    const service = makeService()
    const resolved = await service.resolveWithSources('admin', 'admin-web')

    expect(resolved.policy).toMatchObject({
      maxSessions: 5,
      onNewLogin: 'replace',
      allowConcurrent: true,
      shareToken: false,
    })
    expect(resolved.sources).toMatchObject({
      maxSessions: 'default',
      onNewLogin: 'default',
      allowConcurrent: 'default',
      shareToken: 'default',
    })
  })

  it('表缺失 / 查询异常 → 回落默认，不抛错', async () => {
    const service = makeService({ throwOnRead: true })
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({
      onNewLogin: 'replace',
      maxSessions: 5,
    })
  })

  it('status 不继承：无行 = 启用 default；行内 false = row', async () => {
    const noRow = await makeService().resolveWithSources('admin', 'admin-web')
    expect(noRow.policy.status).toBe(true)
    expect(noRow.sources.status).toBe('default')

    const disabled = await makeService({
      row: policyRow({ status: false }),
    }).resolveWithSources('admin', 'admin-web')
    expect(disabled.policy.status).toBe(false)
    expect(disabled.sources.status).toBe('row')
  })

  it('requireCap 默认随 capSolver 能力：四端（含 miniapp 的 cap-wx）默认都为 true', async () => {
    const service = makeService()
    for (const realm of ['admin', 'app'] as const) {
      expect((await service.resolve(realm, 'admin-web')).requireCap).toBe(true)
      expect((await service.resolve(realm, 'admin-desktop')).requireCap).toBe(true)
      expect((await service.resolve(realm, 'mobile-app')).requireCap).toBe(true)
      expect((await service.resolve(realm, 'miniapp')).requireCap).toBe(true)
    }
  })
})

describe('authClientPolicyService：策略键是 (realm, clientType)', () => {
  it('同一 clientType 在两个 realm 下解析出各自的行', async () => {
    const service = makeService({
      rows: [
        policyRow({ realm: 'admin', clientType: 'miniapp', maxSessions: 2, status: false }),
        policyRow({ realm: 'app', clientType: 'miniapp', maxSessions: 9 }),
      ],
    })

    expect(await service.resolve('admin', 'miniapp')).toMatchObject({
      realm: 'admin',
      clientType: 'miniapp',
      maxSessions: 2,
      status: false,
    })
    expect(await service.resolve('app', 'miniapp')).toMatchObject({
      realm: 'app',
      clientType: 'miniapp',
      maxSessions: 9,
      status: true,
    })
  })

  it('入参 realm 真正参与查表：不存在「按 clientType 推导覆盖入参」', async () => {
    const service = makeService({
      row: policyRow({ realm: 'app', clientType: 'miniapp', maxSessions: 8 }),
    })

    // (admin, miniapp) 没有行 → admin native 默认（MFA floor），不会读到 app 行
    const admin = await service.resolve('admin', 'miniapp')
    expect(admin).toMatchObject({
      realm: 'admin',
      clientType: 'miniapp',
      maxSessions: 5,
      requireMfa: true,
    })
    expect(admin.status).toBe(true)

    const app = await service.resolve('app', 'miniapp')
    expect(app).toMatchObject({ realm: 'app', clientType: 'miniapp', maxSessions: 8 })
  })

  it('admin native 无行时 floor 生效：MFA / device / sign 恒真，CAP 默认要求，TTL 按 admin', async () => {
    const service = makeService()
    const policy = await service.resolve('admin', 'miniapp')

    expect(policy).toMatchObject({
      realm: 'admin',
      requireDevice: true,
      requireSign: true,
      requireMfa: true,
      requireCap: true,
    })
    await expect(service.resolveAbsoluteTtlSeconds(policy)).resolves.toBe(7 * 24 * 60 * 60)
  })

  it('admin native 行显式 require_mfa=false 也不能跌破 floor', async () => {
    const service = makeService({
      row: policyRow({
        realm: 'admin',
        clientType: 'miniapp',
        requireMfa: false,
        requireDevice: false,
        requireSign: false,
      }),
    })

    expect(await service.resolve('admin', 'miniapp')).toMatchObject({
      requireMfa: true,
      requireDevice: true,
      requireSign: true,
    })
  })

  it('缓存键按 realm 隔离：同 clientType 的 admin / app 互不覆盖', async () => {
    const rowState = {
      current: [
        policyRow({ realm: 'admin', clientType: 'miniapp', maxSessions: 2 }),
        policyRow({ realm: 'app', clientType: 'miniapp', maxSessions: 9 }),
      ] as Array<Record<string, unknown>>,
    }
    const repo = {
      findByRealmAndClientType: async (realm: string, clientType: string) =>
        rowState.current.find((row) => row.realm === realm && row.clientType === clientType) ??
        null,
      findByRealm: async (realm: string) => rowState.current.filter((row) => row.realm === realm),
      findAllRows: async () => rowState.current,
    }
    const service = new AuthClientPolicyService({ get: () => undefined } as never, repo as never)

    expect((await service.resolve('admin', 'miniapp')).maxSessions).toBe(2)
    expect((await service.resolve('app', 'miniapp')).maxSessions).toBe(9)

    // 只改 app 行并失效 (app,miniapp)：admin 缓存不能被一起清掉 / 串读
    rowState.current = [
      policyRow({ realm: 'admin', clientType: 'miniapp', maxSessions: 3 }),
      policyRow({ realm: 'app', clientType: 'miniapp', maxSessions: 7 }),
    ]
    service.invalidate('app', 'miniapp')

    expect((await service.resolve('admin', 'miniapp')).maxSessions).toBe(2)
    expect((await service.resolve('app', 'miniapp')).maxSessions).toBe(7)
  })
})

describe('authClientPolicyService：绝对上限与开关', () => {
  it('行内显式 absoluteTtlSeconds 优先', async () => {
    const service = makeService()
    const policy = { ...(await service.resolve('admin', 'admin-web')), absoluteTtlSeconds: 99 }
    await expect(service.resolveAbsoluteTtlSeconds(policy)).resolves.toBe(99)
  })

  it('行内 NULL → 契约 REALM_POLICY 默认（遗留 AUTH_DEFAULT_ABSOLUTE_TTL_* env 被忽略）', async () => {
    vi.stubEnv('AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN', '111')
    vi.stubEnv('AUTH_DEFAULT_ABSOLUTE_TTL_APP', '222')

    const service = makeService()
    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('admin', 'admin-web')),
    ).resolves.toBe(7 * 24 * 60 * 60)
    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('app', 'miniapp')),
    ).resolves.toBe(30 * 24 * 60 * 60)
  })

  it('未配置行 → 默认：admin 7 天、app 30 天', async () => {
    const service = makeService()
    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('admin', 'admin-web')),
    ).resolves.toBe(7 * 24 * 60 * 60)
    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('app', 'miniapp')),
    ).resolves.toBe(30 * 24 * 60 * 60)
  })

  it('reuse 宽限期默认 10 秒，配置后生效', () => {
    expect(makeService().getReuseGraceSeconds()).toBe(10)

    const custom = makeService({ config: { 'auth.client.reuseGraceSeconds': 30 } })
    expect(custom.getReuseGraceSeconds()).toBe(30)
  })

  it('share_token：默认 false；行内 true 时允许跨端共享（仅该端）', async () => {
    const off = makeService()
    await expect(off.isShareTokenAllowed('admin', 'admin-web')).resolves.toBe(false)

    const on = makeService({ row: policyRow({ shareToken: true }) })
    await expect(on.isShareTokenAllowed('admin', 'admin-web')).resolves.toBe(true)
    await expect(on.isShareTokenAllowed('app', 'miniapp')).resolves.toBe(false)
  })

  it('读失败（readFailed=true）时 isShareTokenAllowed 必须返回 false，不能当允许共享', async () => {
    const service = makeService()
    // 即便回落策略本身带 status=true / share_token=true，readFailed 也必须压过字段值
    const resolveWithMetaSpy = vi.spyOn(service, 'resolveWithMeta').mockResolvedValue({
      policy: {
        ...service.resolveInheritedPolicy('admin', 'admin-web'),
        status: true,
        shareToken: true,
      },
      readFailed: true,
      source: 'default',
      version: 0,
    })

    await expect(service.isShareTokenAllowed('admin', 'admin-web')).resolves.toBe(false)
    expect(resolveWithMetaSpy).toHaveBeenCalledWith('admin', 'admin-web')
  })

  it('底层读异常时 isShareTokenAllowed 不抛裸错、返回 false（fail-closed）', async () => {
    const service = makeService({
      row: policyRow({ shareToken: true, status: true }),
      throwOnRead: true,
    })

    await expect(service.isShareTokenAllowed('admin', 'admin-web')).resolves.toBe(false)
  })
})

describe('authClientPolicyService：同 realm 地板（未配置端不能更宽松）', () => {
  it('未配置端被拉到同 realm 最严值；NULL 字段先解析再参与 floor', async () => {
    const service = makeService({
      rows: [
        policyRow({
          clientType: 'admin-web',
          allowConcurrent: false,
          maxSessions: 2,
          onNewLogin: 'replace',
          absoluteTtlSeconds: 100,
          requireCap: true,
        }),
      ],
    })

    const desktop = await service.resolveWithSources('admin', 'admin-desktop')
    expect(desktop.policy.maxSessions).toBe(2)
    expect(desktop.policy.allowConcurrent).toBe(false)
    expect(desktop.policy.absoluteTtlSeconds).toBe(100)
    expect(desktop.policy.requireCap).toBe(true)
    expect(desktop.sources.maxSessions).toBe('realm-floor')
    expect(desktop.sources.allowConcurrent).toBe('realm-floor')
    expect(desktop.sources.absoluteTtlSeconds).toBe('realm-floor')

    // 已配置端保留自身档位
    const web = await service.resolve('admin', 'admin-web')
    expect(web.maxSessions).toBe(2)
    expect(web.absoluteTtlSeconds).toBe(100)
  })

  it('realm-floor 读失败时保留已读到的本端 policy 行（fail-safe）', async () => {
    const service = makeService({
      row: policyRow({
        realm: 'admin',
        clientType: 'admin-web',
        maxSessions: 8,
        requireMfa: true,
      }),
      throwOnRealmRead: true,
    })

    const sources = await service.resolveWithSources('admin', 'admin-web')
    expect(sources.policy.maxSessions).toBe(8)
    expect(sources.policy.requireMfa).toBe(true)
    expect(sources.sources.maxSessions).toBe('row')

    const meta = await service.resolveWithMeta('admin', 'admin-web')
    expect(meta.readFailed).toBe(false)
    expect(meta.policy.maxSessions).toBe(8)
  })

  it('无本端行且 realm-floor 读失败 → 标记 readFailed（不静默按默认更宽松）', async () => {
    const service = makeService({ throwOnRealmRead: true })

    const meta = await service.resolveWithMeta('admin', 'admin-desktop')

    expect(meta.readFailed).toBe(true)
    expect(meta.policy.maxSessions).toBe(5)
  })

  it('resolveWithSourcesMeta / listEffectivePoliciesMeta 透出 readFailed（控制面不把默认当有效行）', async () => {
    const okService = makeService({ row: policyRow({ maxSessions: 8 }) })
    const okMeta = await okService.resolveWithSourcesMeta('admin', 'admin-web')
    expect(okMeta.readFailed).toBe(false)
    expect(okMeta.resolved.policy.maxSessions).toBe(8)
    expect(okMeta.resolved.sources.maxSessions).toBe('row')
    expect(okMeta.resolved.version).toBe(1)

    const failing = makeService({ throwOnRead: true })
    const failedMeta = await failing.resolveWithSourcesMeta('admin', 'admin-web')
    expect(failedMeta.readFailed).toBe(true)
    expect(failedMeta.resolved.sources.status).toBe('default')
    expect(failedMeta.resolved.version).toBe(0)

    const failedAll = await failing.listEffectivePoliciesMeta()
    expect(failedAll).toHaveLength(8)
    expect(failedAll.every((entry) => entry.readFailed)).toBe(true)

    const okAll = await okService.listEffectivePoliciesMeta()
    expect(okAll).toHaveLength(8)
    expect(
      okAll.find(
        (entry) =>
          entry.resolved.policy.realm === 'admin' &&
          entry.resolved.policy.clientType === 'admin-web',
      ),
    ).toMatchObject({ readFailed: false, resolved: { version: 1 } })
  })

  it('已配置端保留自身档位：desktop require_cap=false / 自有 maxSessions / absolute=null', async () => {
    const service = makeService({
      rows: [
        policyRow({ clientType: 'admin-web', maxSessions: 2, absoluteTtlSeconds: 100 }),
        policyRow({
          clientType: 'admin-desktop',
          maxSessions: 9,
          onNewLogin: 'allow',
          absoluteTtlSeconds: null,
          requireCap: false,
        }),
      ],
    })

    const desktop = await service.resolveWithSources('admin', 'admin-desktop')
    expect(desktop.policy.requireCap).toBe(false)
    expect(desktop.policy.maxSessions).toBe(9)
    expect(desktop.policy.onNewLogin).toBe('allow')
    expect(desktop.policy.absoluteTtlSeconds).toBeNull()

    const web = await service.resolveWithSources('admin', 'admin-web')
    expect(web.policy.maxSessions).toBe(2)
    expect(web.policy.onNewLogin).toBe('replace')
    expect(web.policy.absoluteTtlSeconds).toBe(100)
  })
})

describe('authClientPolicyService：缓存与失效', () => {
  it('invalidate 清缓存：改配置后下一次读取生效（key = realm:clientType）', async () => {
    const rowState: { current: Record<string, unknown> | null } = { current: null }
    const configService = { get: () => undefined }
    const repo = {
      findByRealmAndClientType: async () => rowState.current,
      findByRealm: async () => [],
      findAllRows: async () => [],
    }
    const service = new AuthClientPolicyService(configService as never, repo as never)

    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    rowState.current = policyRow({ maxSessions: 1 })
    // 缓存尚未过期 → 仍是 5
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    service.invalidate('admin', 'admin-web')
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(1)
  })

  it('invalidate 只传 realm 时只清该域全部端，其他 realm 缓存保留', async () => {
    const state = {
      rows: [
        policyRow({ realm: 'admin', clientType: 'admin-web', maxSessions: 2 }),
        policyRow({ realm: 'admin', clientType: 'admin-desktop', maxSessions: 3 }),
        policyRow({ realm: 'app', clientType: 'miniapp', maxSessions: 9 }),
      ] as Array<Record<string, unknown>>,
    }
    const repo = {
      findByRealmAndClientType: async (realm: string, clientType: string) =>
        state.rows.find((row) => row.realm === realm && row.clientType === clientType) ?? null,
      findByRealm: async (realm: string) => state.rows.filter((row) => row.realm === realm),
      findAllRows: async () => state.rows,
    }
    const service = new AuthClientPolicyService({ get: () => undefined } as never, repo as never)

    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(2)
    expect((await service.resolve('admin', 'admin-desktop')).maxSessions).toBe(3)
    expect((await service.resolve('app', 'miniapp')).maxSessions).toBe(9)

    state.rows = [
      policyRow({ realm: 'admin', clientType: 'admin-web', maxSessions: 4 }),
      policyRow({ realm: 'admin', clientType: 'admin-desktop', maxSessions: 5 }),
      policyRow({ realm: 'app', clientType: 'miniapp', maxSessions: 1 }),
    ]
    service.invalidate('app')

    // app 域被清 → 读取新值；admin 域缓存仍在（未被误清）
    expect((await service.resolve('app', 'miniapp')).maxSessions).toBe(1)
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(2)
    expect((await service.resolve('admin', 'admin-desktop')).maxSessions).toBe(3)

    service.invalidate()
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(4)
  })

  it('invalidateAndPublish 载荷粒度与本地失效一致（跨实例）', async () => {
    const emitted: Array<{ type: string; payload: unknown }> = []
    const eventBus = {
      emit: (type: string, payload: unknown) => emitted.push({ type, payload }),
      registerReconnectHandler: () => () => undefined,
    }
    const repo = {
      findByRealmAndClientType: async () => null,
      findByRealm: async () => [],
      findAllRows: async () => [],
    }
    const service = new AuthClientPolicyService(
      { get: () => undefined } as never,
      repo as never,
      undefined,
      eventBus as never,
    )

    service.invalidateAndPublish('app')
    service.invalidateAndPublish('app', 'miniapp')
    service.invalidateAndPublish()

    expect(emitted).toEqual([
      { type: 'auth.client_policy.changed', payload: { realm: 'app' } },
      { type: 'auth.client_policy.changed', payload: { realm: 'app', clientType: 'miniapp' } },
      { type: 'auth.client_policy.changed', payload: {} },
    ])
  })

  it('resolveWithSources 不走 60s 缓存（管理面看到最新 version）', async () => {
    const rowState: { current: Record<string, unknown> | null } = {
      current: policyRow({ maxSessions: 1 }),
    }
    const service = new AuthClientPolicyService(
      { get: () => undefined } as never,
      {
        findByRealmAndClientType: async () => rowState.current,
        findByRealm: async () => [],
        findAllRows: async () => [],
      } as never,
    )

    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(1)
    rowState.current = policyRow({ maxSessions: 2, version: 2 })

    expect((await service.resolveWithSources('admin', 'admin-web')).policy.maxSessions).toBe(2)
    expect((await service.resolveWithSources('admin', 'admin-web')).version).toBe(2)
  })
})

describe('authClientPolicyService.resolve：缓存指标', () => {
  function makeMetricService(options: { throwOnRead?: boolean } = {}) {
    const metricsService = new MetricsService()
    const authMetrics = new AuthMetricsService(metricsService)
    const configService = {
      get: (key: string) =>
        ({
          'auth.client.reuseGraceSeconds': 10,
        })[key],
    }
    const repo = {
      findByRealmAndClientType: async () => {
        if (options.throwOnRead === true) throw new Error('relation missing')
        return null
      },
      findByRealm: async () => {
        if (options.throwOnRead === true) throw new Error('relation missing')
        return []
      },
    }
    const service = new AuthClientPolicyService(configService as never, repo as never, authMetrics)
    return { service, metricsService }
  }

  async function readPolicy(metricsService: MetricsService) {
    const values = (await metricsService
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.policyCache)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    return values.values
  }

  it('首次读 miss、第二次命中 hit', async () => {
    const { service, metricsService } = makeMetricService()

    await service.resolve('admin', 'admin-web')
    await service.resolve('admin', 'admin-web')

    expect(await readPolicy(metricsService)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { result: 'miss' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'hit' }, value: 1 }),
      ]),
    )
  })

  it('表读取异常：该次 lookup 恰好一条 error 样本，不同时计 miss', async () => {
    const { service, metricsService } = makeMetricService({ throwOnRead: true })

    await expect(service.resolve('admin', 'admin-web')).resolves.toBeDefined()

    expect(await readPolicy(metricsService)).toEqual([{ labels: { result: 'error' }, value: 1 }])
  })
})

describe('authClientPolicyService：读失败不缓存', () => {
  it('readFailed 结果不写入 60s 缓存：下一次请求重新回源，DB 恢复后立即生效', async () => {
    const healthyRow = policyRow({ maxSessions: 8, version: 2 })
    let fail = true
    let lookups = 0
    const repo = {
      findByRealmAndClientType: async () => {
        lookups += 1
        if (fail) throw new Error('db down')
        return healthyRow
      },
      findByRealm: async () => {
        if (fail) throw new Error('db down')
        return [healthyRow]
      },
      findAllRows: async () => [healthyRow],
    }
    const service = new AuthClientPolicyService({ get: () => undefined } as never, repo as never)

    const first = await service.resolveWithMeta('admin', 'admin-web')
    expect(first.readFailed).toBe(true)
    expect(first.policy.maxSessions).toBe(5)
    expect(lookups).toBe(1)

    // 缓存未钉住失败结果：第二次请求回源（仍失败）
    const second = await service.resolveWithMeta('admin', 'admin-web')
    expect(second.readFailed).toBe(true)
    expect(lookups).toBe(2)

    // DB 恢复后无需等 TTL，立即读到健康值并重新进入缓存
    fail = false
    const recovered = await service.resolveWithMeta('admin', 'admin-web')
    expect(recovered.readFailed).toBe(false)
    expect(recovered.policy.maxSessions).toBe(8)
    expect(recovered.version).toBe(2)
    expect(recovered.source).toBe('row')
    expect(lookups).toBe(3)

    const cached = await service.resolveWithMeta('admin', 'admin-web')
    expect(cached.readFailed).toBe(false)
    expect(cached.policy.maxSessions).toBe(8)
    // 成功结果恢复 60s 缓存
    expect(lookups).toBe(3)
  })
})

describe('authClientPolicyService：新字段（allowed_login_channels / require_mfa_setup）', () => {
  it('缺行默认：allowedLoginChannels 由静态策略推导；requireMfaSetup 按 realm 默认', async () => {
    const service = makeService()

    const adminWeb = await service.resolveWithSources('admin', 'admin-web')
    expect(adminWeb.policy.allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.OAUTH,
      LoginChannel.QR,
    ])
    expect(adminWeb.policy.requireMfaSetup).toBe(true)
    expect(adminWeb.sources.allowedLoginChannels).toBe('default')
    expect(adminWeb.sources.requireMfaSetup).toBe('default')

    const appMini = await service.resolveWithSources('app', 'miniapp')
    expect(appMini.policy.allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.WECHAT,
      LoginChannel.QR,
    ])
    expect(appMini.policy.requireMfaSetup).toBe(false)

    const appMobile = await service.resolveWithSources('app', 'mobile-app')
    expect(appMobile.policy.allowedLoginChannels).toEqual([
      LoginChannel.OTP,
      LoginChannel.OPAQUE,
      LoginChannel.QR,
    ])
    expect(appMobile.policy.requireMfaSetup).toBe(false)
  })

  it('行值：allowedLoginChannels 白名单只与静态默认取交集；[] = 全部禁用；source=row', async () => {
    const narrowed = makeService({
      row: policyRow({
        realm: 'admin',
        clientType: 'admin-web',
        allowedLoginChannels: [LoginChannel.OTP, LoginChannel.WECHAT],
        requireMfaSetup: true,
      }),
    })
    const resolved = await narrowed.resolveWithSources('admin', 'admin-web')
    // WECHAT 不在 admin-web admin 的静态允许集中 → 收窄掉
    expect(resolved.policy.allowedLoginChannels).toEqual([LoginChannel.OTP])
    expect(resolved.sources.allowedLoginChannels).toBe('row')
    expect(resolved.policy.requireMfaSetup).toBe(true)
    expect(resolved.sources.requireMfaSetup).toBe('row')

    const empty = await makeService({
      row: policyRow({
        realm: 'app',
        clientType: 'miniapp',
        allowedLoginChannels: [],
      }),
    }).resolveWithSources('app', 'miniapp')
    expect(empty.policy.allowedLoginChannels).toEqual([])
    expect(empty.sources.allowedLoginChannels).toBe('row')
  })

  it('非法行值 fail-closed：allowedLoginChannels → []、requireMfa/requireMfaSetup → true（仍标 invalid）', async () => {
    const resolved = await makeService({
      row: policyRow({
        allowedLoginChannels: ['otp', 'otp'],
        requireMfa: 'yes',
        requireMfaSetup: 'yes',
      }),
    }).resolveWithSources('admin', 'admin-web')

    // 不再回落静态默认的 otp/opaque/oauth/qr 通道（那会扩权）；空数组 = 全关
    expect(resolved.sources.allowedLoginChannels).toBe('invalid')
    expect(resolved.policy.allowedLoginChannels).toEqual([])
    // admin-web 默认 requireMfa=false；非法值必须按 true 处理
    expect(resolved.sources.requireMfa).toBe('invalid')
    expect(resolved.policy.requireMfa).toBe(true)
    expect(resolved.sources.requireMfaSetup).toBe('invalid')
    expect(resolved.policy.requireMfaSetup).toBe(true)
  })

  it('非法行值 fail-closed 对 app realm 同样生效（不回落 requireMfa=false / 默认通道）', async () => {
    const resolved = await makeService({
      row: policyRow({
        realm: 'app',
        clientType: 'miniapp',
        allowedLoginChannels: 'otp',
        requireMfa: 'yes',
        requireMfaSetup: 1,
      }),
    }).resolveWithSources('app', 'miniapp')

    expect(resolved.sources.allowedLoginChannels).toBe('invalid')
    expect(resolved.policy.allowedLoginChannels).toEqual([])
    expect(resolved.sources.requireMfa).toBe('invalid')
    expect(resolved.policy.requireMfa).toBe(true)
    expect(resolved.sources.requireMfaSetup).toBe('invalid')
    expect(resolved.policy.requireMfaSetup).toBe(true)
  })

  it('admin realm floor：require_mfa_setup=false 不能跌破域下限；app realm 允许显式开启', async () => {
    const admin = await makeService({
      row: policyRow({ requireMfaSetup: false }),
    }).resolveWithSources('admin', 'admin-web')
    expect(admin.policy.requireMfaSetup).toBe(true)
    expect(admin.sources.requireMfaSetup).toBe('default')

    const app = await makeService({
      row: policyRow({
        realm: 'app',
        clientType: 'miniapp',
        requireMfaSetup: true,
      }),
    }).resolveWithSources('app', 'miniapp')
    expect(app.policy.requireMfaSetup).toBe(true)
    expect(app.sources.requireMfaSetup).toBe('row')
  })
})
