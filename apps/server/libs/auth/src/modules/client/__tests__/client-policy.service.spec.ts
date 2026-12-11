import type { IWalnutAdminClientType } from '@walnut/contract'
import { getRealmByClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * P1-3（2026-12-11）：auth_client_policy 读取与 env 兜底。
 *
 * 判据：DB 行优先 → env 兜底 → 内置默认（D5 / contract）；表缺失或查询异常**不阻断
 * 登录**（回落默认并记 error）。缓存只影响生效延迟，不影响语义。
 *
 * 179346（2026-12-11 去重）：策略行没有 `realm` 列，realm 由 `clientType` 按
 * contract 映射推导；`resolve(realm, clientType)` 的 realm 入参不参与查表。
 */

interface IConfigValues {
  [key: string]: unknown
}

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
    'auth.client.realmEnforce': false,
    'auth.client.clientEnforce': false,
    'auth.client.reuseGraceSeconds': 10,
    ...options.config,
  }
  const configService = {
    get: (key: string) => config[key],
  }
  const allRows = options.rows ?? (options.row ? [options.row] : [])
  const repo = {
    // 179346：唯一键是 client_type，不再有 realm 维度
    findByClientType: async (clientType: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return allRows.find((row) => row.clientType === clientType) ?? null
    },
    // P1-3 floor：同 realm 已配置行（realm 由 clientType 推导后展开）
    findByRealm: async (realm: string) => {
      if (options.throwOnRead === true || options.throwOnRealmRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return allRows.filter(
        (row) => getRealmByClientType(row.clientType as IWalnutAdminClientType) === realm,
      )
    },
  }

  return new AuthClientPolicyService(configService as never, repo as never)
}

/** 策略行工厂（只填 floor 相关字段；无 realm 列） */
function policyRow(patch: Record<string, unknown>) {
  return {
    clientType: 'admin-web',
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: null,
    requireDevice: true,
    requireSign: true,
    requireCap: true,
    requireMfa: false,
    status: true,
    ...patch,
  }
}

describe('authClientPolicyService：读取顺序与兜底', () => {
  it('无 DB 行 → 内置默认（reject / 5 / requireDevice+Sign+Cap / 绝对上限 null）', async () => {
    const service = makeService()
    const policy = await service.resolve('admin', 'admin-web')

    expect(policy).toMatchObject({
      realm: 'admin',
      clientType: 'admin-web',
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 5,
      onNewLogin: 'reject',
      replaceScope: 'same_client',
      absoluteTtlSeconds: null,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      status: true,
    })
  })

  it('dB 行优先于 env / 内置默认', async () => {
    const service = makeService({
      config: { 'auth.client.fallbackMaxSessions': 9, 'auth.client.fallbackOnNewLogin': 'allow' },
      row: {
        clientType: 'admin-web',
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
        status: true,
      },
    })

    const policy = await service.resolve('admin', 'admin-web')

    expect(policy).toMatchObject({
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
  })

  it('env 兜底：无 DB 行时 maxSessions / onNewLogin / replaceScope 可配', async () => {
    const service = makeService({
      config: {
        'auth.client.fallbackMaxSessions': 12,
        'auth.client.fallbackOnNewLogin': 'replace',
        'auth.client.fallbackReplaceScope': 'all_clients',
      },
    })

    const policy = await service.resolve('app', 'miniapp')

    expect(policy).toMatchObject({
      realm: 'app',
      clientType: 'miniapp',
      maxSessions: 12,
      onNewLogin: 'replace',
      replaceScope: 'all_clients',
    })
  })

  it('dB 行里的非法枚举值回落到内置默认（不把脏数据当成策略）', async () => {
    const service = makeService({
      row: {
        clientType: 'admin-web',
        allowConcurrent: true,
        shareToken: false,
        maxSessions: 5,
        onNewLogin: 'destroy-everything',
        replaceScope: 'galaxy',
        absoluteTtlSeconds: null,
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: false,
        status: true,
      },
    })

    const policy = await service.resolve('admin', 'admin-web')
    expect(policy.onNewLogin).toBe('reject')
    expect(policy.replaceScope).toBe('same_client')
  })

  it('表缺失 / 查询异常 → 回落默认，不抛错', async () => {
    const service = makeService({ throwOnRead: true })
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({
      onNewLogin: 'reject',
      maxSessions: 5,
    })
  })
})

describe('authClientPolicyService：realm 由 clientType 推导（179346）', () => {
  it('四端策略行仍可读：realm 由映射推导，行上不再有 realm 列', async () => {
    const service = makeService({
      rows: [
        policyRow({ clientType: 'admin-web', maxSessions: 3 }),
        policyRow({ clientType: 'admin-desktop', maxSessions: 4, requireCap: false }),
        policyRow({ clientType: 'miniapp', maxSessions: 5 }),
        policyRow({ clientType: 'mobile-app', maxSessions: 6 }),
      ],
    })

    const web = await service.resolve('admin', 'admin-web')
    expect(web).toMatchObject({ realm: 'admin', clientType: 'admin-web', maxSessions: 3 })

    const desktop = await service.resolve('admin', 'admin-desktop')
    expect(desktop).toMatchObject({
      realm: 'admin',
      clientType: 'admin-desktop',
      maxSessions: 4,
      requireCap: false,
    })

    const mini = await service.resolve('app', 'miniapp')
    expect(mini).toMatchObject({ realm: 'app', clientType: 'miniapp', maxSessions: 5 })

    const app = await service.resolve('app', 'mobile-app')
    expect(app).toMatchObject({ realm: 'app', clientType: 'mobile-app', maxSessions: 6 })
  })

  it('入参 realm 与推导不一致时不参与查表：以 clientType 推导为准', async () => {
    const service = makeService({
      row: policyRow({ clientType: 'miniapp', maxSessions: 8 }),
    })

    // 观察模式下 admin 入口声明了 app realm 的端：策略按端（app）读，不按入参 admin 找
    const policy = await service.resolve('admin', 'miniapp')
    expect(policy).toMatchObject({ realm: 'app', clientType: 'miniapp', maxSessions: 8 })
  })
})

describe('authClientPolicyService：绝对上限（D5）与开关', () => {
  it('行内显式 absoluteTtlSeconds 优先', async () => {
    const service = makeService()
    const policy = { ...(await service.resolve('admin', 'admin-web')), absoluteTtlSeconds: 99 }
    await expect(service.resolveAbsoluteTtlSeconds(policy)).resolves.toBe(99)
  })

  it('行内为空 → env 默认（按推导 realm 分别配置）', async () => {
    const service = makeService({
      config: {
        'auth.client.absoluteTtlAdmin': 111,
        'auth.client.absoluteTtlApp': 222,
      },
    })

    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('admin', 'admin-web')),
    ).resolves.toBe(111)
    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('app', 'miniapp')),
    ).resolves.toBe(222)
  })

  it('env 也未配置 → D5 默认：admin 7 天、app 30 天', async () => {
    const service = makeService({
      config: {
        'auth.client.absoluteTtlAdmin': undefined,
        'auth.client.absoluteTtlApp': undefined,
      },
    })

    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('admin', 'admin-web')),
    ).resolves.toBe(7 * 24 * 60 * 60)
    await expect(
      service.resolveAbsoluteTtlSeconds(await service.resolve('app', 'miniapp')),
    ).resolves.toBe(30 * 24 * 60 * 60)
  })

  it('两个强制开关默认关闭（观察模式）', () => {
    const service = makeService()
    expect(service.isRealmEnforced()).toBe(false)
    expect(service.isClientEnforced()).toBe(false)
    expect(service.getReuseGraceSeconds()).toBe(10)
  })

  it('开关打开后生效', () => {
    const service = makeService({
      config: {
        'auth.client.realmEnforce': true,
        'auth.client.clientEnforce': true,
        'auth.client.reuseGraceSeconds': 30,
      },
    })

    expect(service.isRealmEnforced()).toBe(true)
    expect(service.isClientEnforced()).toBe(true)
    expect(service.getReuseGraceSeconds()).toBe(30)
  })

  it('share_token：默认 false；行内 true 时允许跨端共享（仅该端）', async () => {
    const off = makeService()
    await expect(off.isShareTokenAllowed('admin', 'admin-web')).resolves.toBe(false)

    const on = makeService({
      row: {
        clientType: 'admin-web',
        allowConcurrent: true,
        shareToken: true,
        maxSessions: 5,
        onNewLogin: 'reject',
        replaceScope: 'same_client',
        absoluteTtlSeconds: null,
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: false,
        status: true,
      },
    })

    await expect(on.isShareTokenAllowed('admin', 'admin-web')).resolves.toBe(true)
    // 未配置的端走默认（false）
    await expect(on.isShareTokenAllowed('app', 'miniapp')).resolves.toBe(false)
  })

  it('同 realm 未配置端不能绕过最严策略（P1-3 地板）', async () => {
    const service = makeService({
      rows: [
        policyRow({
          clientType: 'admin-web',
          maxSessions: 2,
          onNewLogin: 'replace',
          absoluteTtlSeconds: 100,
        }),
      ],
      config: { 'auth.client.fallbackMaxSessions': 99 },
    })

    // admin-desktop 没有配置行：不能拿到 env/默认的 99 会话 / 更长 TTL，
    // 必须被拉到同 realm（admin）已配置行 admin-web 的最严值
    const policy = await service.resolve('admin', 'admin-desktop')
    expect(policy.maxSessions).toBe(2)
    expect(['reject', 'replace']).toContain(policy.onNewLogin)
    expect(policy.absoluteTtlSeconds).toBe(100)
    expect(policy.requireCap).toBe(true)

    // 已配置端自身也不会被 env 抬升
    const web = await service.resolve('admin', 'admin-web')
    expect(web.maxSessions).toBe(2)
    expect(web.absoluteTtlSeconds).toBe(100)
  })

  it('已配置端保留自身档位：desktop require_cap=false / 自有 maxSessions / absolute=null（P1-A）', async () => {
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

    const desktop = await service.resolve('admin', 'admin-desktop')
    expect(desktop.requireCap, '已配置端不被其他端的 true OR 覆盖').toBe(false)
    expect(desktop.maxSessions).toBe(9)
    expect(desktop.onNewLogin).toBe('allow')
    expect(desktop.absoluteTtlSeconds, 'null 保留给 env 兜底').toBeNull()

    // 已配置 admin-web 也不被 desktop 的 allow/9 改写
    const web = await service.resolve('admin', 'admin-web')
    expect(web.maxSessions).toBe(2)
    expect(web.onNewLogin).toBe('reject')
    expect(web.absoluteTtlSeconds).toBe(100)
  })

  it('findByRealm 抛错：未配置端回落到内置默认（不阻断登录）', async () => {
    const service = makeService({ throwOnRealmRead: true })

    await expect(service.resolve('admin', 'miniapp')).resolves.toMatchObject({
      clientType: 'miniapp',
      onNewLogin: 'reject',
      maxSessions: 5,
    })
  })

  it('invalidate 清缓存：改配置后下一次读取生效（key 用推导 realm）', async () => {
    const rowState: { current: Record<string, unknown> | null } = { current: null }
    const configService = { get: () => undefined }
    const repo = {
      findByClientType: async () => rowState.current,
      findByRealm: async () => [],
    }
    const service = new AuthClientPolicyService(configService as never, repo as never)

    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    rowState.current = { clientType: 'admin-web', maxSessions: 1 }
    // 缓存尚未过期 → 仍是 5
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    service.invalidate('admin', 'admin-web')
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(1)
  })
})
