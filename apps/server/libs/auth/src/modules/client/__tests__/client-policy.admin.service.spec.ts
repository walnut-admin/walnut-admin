import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { Logger } from '@nestjs/common'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyAdminService } from '../client-policy-admin.service'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * 管理 service：乐观锁 / 缺行 upsert / NULL 继承 / 自锁保护 / 审计 / 缓存失效。
 * 用真实 AuthClientPolicyService + 内存 repo，验证两层组合后的语义（不是纯 mock 回放）。
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

type Row = Record<string, unknown>

interface IHarnessOptions {
  rows?: Row[]
  /** updateByClientTypeWithVersion 强制返回 null（模拟并发竞争） */
  forceUpdateMiss?: boolean
  /** insertPolicy 抛唯一键冲突 */
  insertConflict?: boolean
  /** F-01：模拟 auth_client_policy 读失败 */
  throwOnRead?: boolean
}

function adminActor(
  patch: Partial<IWalnutAdminAccessTokenPayload> = {},
): IWalnutAdminAccessTokenPayload {
  return {
    userName: 'it-admin',
    userId: '00000000-0000-4000-8000-000000000001',
    roleIds: [],
    roleNames: ['developer'],
    currentRole: null,
    roleMode: 'combinable',
    currentRoleName: 'developer',
    realm: 'admin',
    ct: 'admin-web',
    mfaSetup: true,
    mfaVerified: true,
    ...patch,
  }
}

function row(patch: Row = {}): Row {
  return {
    id: '10000000-0000-4000-8000-000000000001',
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
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...patch,
  }
}

function createHarness(options: IHarnessOptions = {}) {
  const state = { rows: options.rows ?? [row()] }
  const repo = {
    findByRealmAndClientType: async (realm: string, clientType: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return (
        state.rows.find((item) => item.realm === realm && item.clientType === clientType) ?? null
      )
    },
    findByRealm: async (realm: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return state.rows.filter((item) => item.realm === realm)
    },
    findAllRows: async () => state.rows,
    updateByRealmAndClientTypeWithVersion: async (
      realm: string,
      clientType: string,
      patch: Row,
      expectedVersion: number,
    ) => {
      if (options.forceUpdateMiss === true) return null
      const current = state.rows.find(
        (item) => item.realm === realm && item.clientType === clientType,
      )
      if (current === undefined || current.version !== expectedVersion) return null

      Object.assign(current, patch, {
        version: expectedVersion + 1,
        updatedAt: new Date('2026-12-12T00:00:00.000Z'),
      })
      return current
    },
    insertPolicy: async (insert: Row) => {
      if (options.insertConflict === true) {
        const error = new Error('duplicate key') as Error & { code: string }
        error.code = '23505'
        throw error
      }
      if (
        state.rows.some(
          (item) => item.realm === insert.realm && item.clientType === insert.clientType,
        )
      ) {
        const error = new Error('duplicate key') as Error & { code: string }
        error.code = '23505'
        throw error
      }
      const created = row({
        ...insert,
        id: '10000000-0000-4000-8000-000000000002',
        version: 1,
        createdAt: new Date('2026-12-12T00:00:00.000Z'),
        updatedAt: new Date('2026-12-12T00:00:00.000Z'),
      })
      state.rows.push(created)
      return created
    },
  }
  const policyService = new AuthClientPolicyService(
    { get: () => undefined } as never,
    repo as never,
  )
  const audit = { emit: vi.fn() }
  const service = new AuthClientPolicyAdminService(policyService, repo as never, audit as never)

  return { service, policyService, state, repo, audit }
}

describe('authClientPolicyAdminService：读', () => {
  it('list / read 返回生效值 + sources + version / updatedAt', async () => {
    const { service } = createHarness({
      rows: [row({ maxSessions: 8, version: 3 })],
    })

    const list = await service.list(adminActor())
    // K7b：矩阵是 (realm, clientType)；同一 ct 在两个域下各一行。
    // K7c：四端 × 两域 = 8 行（admin-mobile 已移除）。
    expect(list.map((item) => `${item.realm}:${item.clientType}`)).toEqual([
      'admin:admin-web',
      'admin:admin-desktop',
      'admin:miniapp',
      'admin:mobile-app',
      'app:admin-web',
      'app:admin-desktop',
      'app:miniapp',
      'app:mobile-app',
    ])
    expect(list[0]).toMatchObject({
      clientType: 'admin-web',
      realm: 'admin',
      maxSessions: 8,
      version: 3,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(list[0]?.sources.maxSessions).toBe('row')
    // 缺行端：version=0 / updatedAt=null / 默认值
    expect(list[1]).toMatchObject({ clientType: 'admin-desktop', version: 0, updatedAt: null })
    // K7c：admin × miniapp 是双域载体的 admin 档位（默认 maxSessions=5 + MFA floor）。
    expect(list[2]).toMatchObject({
      clientType: 'miniapp',
      realm: 'admin',
      maxSessions: 5,
      requireMfa: true,
      version: 0,
      updatedAt: null,
    })

    const read = await service.read('admin', 'admin-web', adminActor())
    expect(read).toMatchObject({ clientType: 'admin-web', version: 3 })
    expect(read.absoluteTtlSeconds).toBe(7 * 24 * 60 * 60)
  })

  it('app realm actor 读 list / read → 40105（service 层纵深）', async () => {
    const { service } = createHarness({ rows: [row()] })
    const appActor = adminActor({ realm: 'app', ct: 'miniapp' })

    await expect(service.list(appActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    await expect(service.read('admin', 'admin-web', appActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('list / read 在 auth_client_policy 读失败时抛 50301（不把默认策略当当前值返回）', async () => {
    const { service } = createHarness({ throwOnRead: true })

    await expect(service.list(adminActor())).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
    await expect(service.read('admin', 'admin-web', adminActor())).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
  })

  it('actor 缺 realm / realm=null → 40105（不再默认 admin）', async () => {
    const { service } = createHarness()
    for (const actor of [{}, { realm: null }]) {
      await expect(service.list(actor)).rejects.toBeInstanceOf(
        WalnutAdminExceptionNoAccessPermission,
      )
      await expect(service.read('admin', 'admin-web', actor)).rejects.toBeInstanceOf(
        WalnutAdminExceptionNoAccessPermission,
      )
    }
  })
})

describe('authClientPolicyAdminService：update（乐观锁 / upsert / 三态）', () => {
  it('读失败时 update / updateStatus 均 50301，且不写库、不审计', async () => {
    const { service, state, audit } = createHarness({ throwOnRead: true })
    const before = JSON.stringify(state.rows)

    await expect(
      service.update(
        'admin',
        'admin-web',
        { maxSessions: 8 },
        1,
        'apply approved change',
        adminActor(),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
    await expect(
      service.updateStatus('admin', 'admin-web', false, 1, 'apply approved change', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)

    expect(JSON.stringify(state.rows)).toBe(before)
    expect(audit.emit).not.toHaveBeenCalled()
  })

  it('版本匹配：写显式字段，version+1，after-commit 失效缓存', async () => {
    const { service, policyService, state } = createHarness()

    // 先读一次把默认值（5）放进 60s 缓存
    expect((await policyService.resolve('admin', 'admin-web')).maxSessions).toBe(5)

    const view = await service.update(
      'admin',
      'admin-web',
      { maxSessions: 8 },
      1,
      'raise max sessions',
      adminActor(),
    )

    expect(view).toMatchObject({ maxSessions: 8, version: 2, sources: { maxSessions: 'row' } })
    expect(state.rows[0]).toMatchObject({ maxSessions: 8, version: 2 })
    // runAfterCommit 在无事务上下文时内联执行 → 同实例 resolve 立即生效
    expect((await policyService.resolve('admin', 'admin-web')).maxSessions).toBe(8)
  })

  it('版本不一致 → 40003', async () => {
    const { service } = createHarness()
    await expect(
      service.update('admin', 'admin-web', { maxSessions: 8 }, 2, 'stale version', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('缺行 upsert：expectedVersion=0 插入；未显式配置的列全部 NULL（继承）', async () => {
    const { service, state } = createHarness({ rows: [] })

    const view = await service.update(
      'admin',
      'admin-web',
      { maxSessions: 3 },
      0,
      'create policy row',
      adminActor(),
    )

    expect(view).toMatchObject({ maxSessions: 3, version: 1, status: true })
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      clientType: 'admin-web',
      maxSessions: 3,
      allowConcurrent: null,
      shareToken: null,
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
    })
  })

  it('缺行但 expectedVersion 非 0 → 40003', async () => {
    const { service } = createHarness({ rows: [] })
    await expect(
      service.update('admin', 'admin-web', { maxSessions: 3 }, 5, 'wrong expected', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('并发更新 affected=0 → 40003', async () => {
    const { service } = createHarness({ forceUpdateMiss: true })
    await expect(
      service.update('admin', 'admin-web', { maxSessions: 3 }, 1, 'raced', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('并发 upsert 撞唯一键 → 40003', async () => {
    const { service } = createHarness({ rows: [], insertConflict: true })
    await expect(
      service.update('admin', 'admin-web', { maxSessions: 3 }, 0, 'raced insert', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('null = 恢复继承；undefined = 不动', async () => {
    const { service, state } = createHarness({
      rows: [row({ maxSessions: 8, requireDevice: true })],
    })

    await service.update(
      'admin',
      'admin-web',
      { maxSessions: null, requireDevice: undefined },
      1,
      'inherit max sessions',
      adminActor(),
    )

    expect(state.rows[0]?.maxSessions).toBeNull()
    expect(state.rows[0]?.requireDevice).toBe(true)
  })

  it('标准 CAP 灰度 / 回滚：desktop / mobile-app 可显式 requireCap=false，null 恢复继承 true', async () => {
    for (const [realm, clientType] of [
      ['admin', 'admin-desktop'],
      ['app', 'admin-desktop'],
      ['admin', 'mobile-app'],
      ['app', 'mobile-app'],
    ] as const) {
      const { service, state } = createHarness({
        rows: [row({ realm, clientType })],
      })

      const off = await service.update(
        realm,
        clientType,
        { requireCap: false },
        1,
        'cap grey rollback',
        adminActor(),
      )
      expect(off, `${realm}:${clientType}`).toMatchObject({
        requireCap: false,
        sources: { requireCap: 'row' },
      })
      expect(state.rows[0]?.requireCap, `${realm}:${clientType}`).toBe(false)

      const inherited = await service.update(
        realm,
        clientType,
        { requireCap: null },
        2,
        'cap back to default',
        adminActor(),
      )
      expect(inherited, `${realm}:${clientType}`).toMatchObject({
        requireCap: true,
        sources: { requireCap: 'default' },
      })
    }
  })

  it('只有 reason（没有任何配置字段）→ 40099', async () => {
    const { service } = createHarness()
    await expect(
      service.update('admin', 'admin-web', {}, 1, 'no fields at all', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('非法值 → 40099（maxSessions 越界 / TTL 越界 / 枚举非法）', async () => {
    const { service } = createHarness()

    await expect(
      service.update(
        'admin',
        'admin-web',
        { maxSessions: 101 },
        1,
        'too many sessions',
        adminActor(),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      service.update(
        'admin',
        'admin-web',
        { absoluteTtlSeconds: 59 },
        1,
        'ttl too short',
        adminActor(),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    await expect(
      service.update(
        'admin',
        'admin-web',
        { onNewLogin: 'sometimes' as never },
        1,
        'bad enum',
        adminActor(),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('app realm actor → 40105', async () => {
    const { service } = createHarness()
    await expect(
      service.update(
        'admin',
        'admin-web',
        { maxSessions: 3 },
        1,
        'app realm actor',
        adminActor({ realm: 'app', ct: 'miniapp' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
  })

  it('跨字段：allow + maxSessions=1 / status=true + requireDevice=false → 40099', async () => {
    const { service } = createHarness()

    await expect(
      service.update(
        'admin',
        'admin-web',
        { onNewLogin: 'allow', maxSessions: 1 },
        1,
        'allow single session',
        adminActor(),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    await expect(
      service.update(
        'admin',
        'admin-web',
        { requireDevice: false },
        1,
        'disable device proof',
        adminActor(),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('审计：who / clientType / reason / fields / 前后 version', async () => {
    const { service, audit } = createHarness()
    await service.update('admin', 'admin-web', { maxSessions: 8 }, 1, 'audit me', adminActor())

    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'policy_update',
        outcome: 'success',
        actorId: '00000000-0000-4000-8000-000000000001',
        clientType: 'admin-web',
        realm: 'admin',
        reason: 'audit me',
        meta: {
          fields: ['maxSessions'],
          beforeVersion: 1,
          afterVersion: 2,
        },
      }),
    )
  })
})

describe('authClientPolicyAdminService：updateStatus（启停 / 自锁）', () => {
  it('停用当前请求端 → 40099', async () => {
    const { service } = createHarness()
    await expect(
      service.updateStatus('admin', 'admin-web', false, 1, 'disable current', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('缺行端按默认启用计入：其他 admin 端未配置时允许停用显式行', async () => {
    const { service, state } = createHarness({
      rows: [row({ clientType: 'admin-desktop', version: 1 })],
    })

    const disabled = await service.updateStatus(
      'admin',
      'admin-desktop',
      false,
      1,
      'disable explicit row while defaults stay enabled',
      adminActor(),
    )

    expect(disabled.status).toBe(false)
    expect(state.rows[0]?.version).toBe(2)
  })

  it('显式停用全部其他 admin 端后才能判定最后一个 admin 端 → 40099', async () => {
    const { service } = createHarness({
      rows: [
        row({ clientType: 'admin-web', status: false, version: 1 }),
        row({ clientType: 'admin-desktop', status: true, version: 1 }),
        row({ clientType: 'miniapp', status: false, version: 1 }),
        row({ clientType: 'mobile-app', status: false, version: 1 }),
      ],
    })

    await expect(
      service.updateStatus(
        'admin',
        'admin-desktop',
        false,
        1,
        'disable last admin endpoint',
        adminActor({ ct: 'miniapp' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('停用非当前端（同 realm 还有别的启用端）→ 成功；app 端最后停用只 warn', async () => {
    const { service, state } = createHarness({
      rows: [
        row({ clientType: 'admin-web', version: 1 }),
        row({ clientType: 'admin-desktop', version: 1 }),
      ],
    })

    const disabled = await service.updateStatus(
      'admin',
      'admin-desktop',
      false,
      1,
      'disable desktop',
      adminActor(),
    )
    expect(disabled.status).toBe(false)
    expect(state.rows[1]?.version).toBe(2)

    const appHarness = createHarness({
      rows: [row({ realm: 'app', clientType: 'miniapp', version: 1 })],
    })
    const appView = await appHarness.service.updateStatus(
      'app',
      'miniapp',
      false,
      1,
      'disable app endpoint',
      adminActor(),
    )
    expect(appView.status).toBe(false)
  })

  it('p0：四端都可承载 app —— 其余三端显式停用后最后停用 app 端才 warn', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const { service } = createHarness({
        rows: [
          row({ realm: 'app', clientType: 'admin-web', status: false, version: 1 }),
          row({ realm: 'app', clientType: 'admin-desktop', status: false, version: 1 }),
          row({ realm: 'app', clientType: 'miniapp', status: false, version: 1 }),
          row({ realm: 'app', clientType: 'mobile-app', status: true, version: 1 }),
        ],
      })

      const view = await service.updateStatus(
        'app',
        'mobile-app',
        false,
        1,
        'disable last app endpoint',
        adminActor(),
      )

      expect(view.status).toBe(false)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("disabling the last app-realm endpoint 'mobile-app'"),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('rev-arch-08：app realm 另一个允许 app 的端缺行默认启用 → 不视为最后端', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    try {
      const { service } = createHarness({
        rows: [row({ realm: 'app', clientType: 'miniapp', status: true, version: 1 })],
      })

      const view = await service.updateStatus(
        'app',
        'miniapp',
        false,
        1,
        'disable miniapp while mobile-app default enabled',
        adminActor(),
      )

      expect(view.status).toBe(false)
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('last app-realm'))
    } finally {
      warn.mockRestore()
    }
  })

  it('admin realm：dual-realm 原生端（miniapp）可承载 admin，缺行默认启用时允许停用另一端', async () => {
    const { service } = createHarness({
      rows: [
        row({ clientType: 'admin-web', status: false, version: 1 }),
        row({ clientType: 'admin-desktop', status: false, version: 1 }),
        row({ clientType: 'mobile-app', status: true, version: 1 }),
      ],
    })

    const view = await service.updateStatus(
      'admin',
      'mobile-app',
      false,
      1,
      'disable mobile-app while miniapp default stays enabled',
      adminActor({ ct: 'miniapp' }),
    )
    expect(view.status).toBe(false)
  })

  it('status=false 后允许 requireDevice=false；再次启用必须先把 device/sign 恢复', async () => {
    const { service } = createHarness({
      rows: [
        row({ clientType: 'admin-web', version: 1 }),
        row({ clientType: 'admin-desktop', version: 1 }),
      ],
    })

    // 停用 desktop（非当前端；admin-web 仍启用）
    await service.updateStatus('admin', 'admin-desktop', false, 1, 'disable desktop', adminActor())
    // 停用端允许降档
    const downgraded = await service.update(
      'admin',
      'admin-desktop',
      { requireDevice: false, requireSign: false },
      2,
      'no traffic while disabled',
      adminActor(),
    )
    expect(downgraded).toMatchObject({ status: false, requireDevice: false, requireSign: false })

    // 直接启用会被跨字段校验拒绝
    await expect(
      service.updateStatus('admin', 'admin-desktop', true, 3, 're-enable too early', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    // 先恢复 device/sign 再启用
    await service.update(
      'admin',
      'admin-desktop',
      { requireDevice: true, requireSign: true },
      3,
      'restore floors before enabling',
      adminActor(),
    )
    const enabled = await service.updateStatus(
      'admin',
      'admin-desktop',
      true,
      4,
      're-enable desktop',
      adminActor(),
    )
    expect(enabled.status).toBe(true)
  })
})
