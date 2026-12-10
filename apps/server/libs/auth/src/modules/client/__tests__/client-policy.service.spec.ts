import { describe, expect, it } from 'vitest'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * P1-3（2026-12-11）：auth_client_policy 读取与 env 兜底。
 *
 * 判据：DB 行优先 → env 兜底 → 内置默认（D5 / contract）；表缺失或查询异常**不阻断
 * 登录**（回落默认并记 error）。缓存只影响生效延迟，不影响语义。
 */

interface IConfigValues {
  [key: string]: unknown
}

function makeService(
  options: {
    config?: IConfigValues
    row?: Record<string, unknown> | null
    throwOnRead?: boolean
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
  const repo = {
    findByRealmAndClientType: async (realm: string, clientType: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      const row = options.row
      return row && row.realm === realm && row.clientType === clientType ? row : null
    },
  }

  return new AuthClientPolicyService(configService as never, repo as never)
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
        realm: 'admin',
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
        realm: 'admin',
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

describe('authClientPolicyService：绝对上限（D5）与开关', () => {
  it('行内显式 absoluteTtlSeconds 优先', async () => {
    const service = makeService()
    const policy = { ...(await service.resolve('admin', 'admin-web')), absoluteTtlSeconds: 99 }
    await expect(service.resolveAbsoluteTtlSeconds(policy)).resolves.toBe(99)
  })

  it('行内为空 → env 默认（按 realm 分别配置）', async () => {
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
        realm: 'admin',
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

  it('invalidate 清缓存：改配置后下一次读取生效', async () => {
    const rowState: { current: Record<string, unknown> | null } = { current: null }
    const configService = { get: () => undefined }
    const repo = { findByRealmAndClientType: async () => rowState.current }
    const service = new AuthClientPolicyService(configService as never, repo as never)

    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    rowState.current = { realm: 'admin', clientType: 'admin-web', maxSessions: 1 }
    // 缓存尚未过期 → 仍是 5
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    service.invalidate('admin', 'admin-web')
    expect((await service.resolve('admin', 'admin-web')).maxSessions).toBe(1)
  })
})
