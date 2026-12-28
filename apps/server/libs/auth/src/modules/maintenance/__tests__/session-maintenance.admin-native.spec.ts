import type { DataSource } from 'typeorm'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { ClientTypeList } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import {
  assertMaintenanceDataSourcePrivileges,
  buildMaintenanceAdminDataSourceOptions,
  SESSION_KEY_RETRY_BATCH_SIZE,
  SessionMaintenanceBasicRepository,
} from '../session-maintenance.basic.repository'

/**
 * 存量维护仓储：合法端谓词由 contract `ClientTypeList` 生成，管理通道 preflight 校验
 * BYPASSRLS/SUPERUSER，并继承运行时 SSL / statement_timeout 等连接选项。
 * 单测不连 PG：假 manager / 假 DataSource 只钉 SQL 形状与连接配置。
 */

interface IQueryCall {
  sql: string
  params: unknown[]
}

function createRepository(
  rows: Array<Record<string, unknown>> = [],
  queryHandler?: (sql: string, params: unknown[]) => unknown,
) {
  const calls: IQueryCall[] = []
  const manager = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params })
      if (queryHandler !== undefined) {
        return queryHandler(sql, params)
      }
      return sql.includes('GROUP BY client_type') ? rows : []
    }),
  }
  const dataSource = {
    options: { host: 'localhost', port: 5432, database: 'walnut_test' },
    manager,
  }
  const repository = new SessionMaintenanceBasicRepository(
    dataSource as never,
    { get: () => undefined } as never,
  )

  // 绕过管理通道懒连接（单测不连 PG）：只替换取 manager 的入口
  ;(
    repository as unknown as {
      getMaintenanceDataSource: () => Promise<typeof dataSource>
    }
  ).getMaintenanceDataSource = async () => dataSource

  return { repository, calls }
}

describe('sessionMaintenanceBasicRepository：原生载体不是遗留端', () => {
  it('listLegacy 的合法端谓词由 ClientTypeList 生成占位符，不硬编码四端', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const call = calls[0]
    const sql = call?.sql ?? ''
    const expectedPlaceholders = ClientTypeList.map((_, index) => `$${index + 1}`).join(', ')
    expect(sql).toContain(`rt.client_type NOT IN (${expectedPlaceholders})`)
    expect(sql).not.toContain("'admin-web'")
    expect(sql).not.toContain("'admin-desktop'")
    expect(sql).not.toContain("'miniapp'")
    expect(sql).not.toContain("'mobile-app'")
    expect(sql).not.toContain('admin-mobile')
    expect(call?.params.slice(0, ClientTypeList.length)).toEqual([...ClientTypeList])
  })

  it('listLegacy 只按 client_type 判异常：不读账号表、不做 CASE 推导', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    // 合法端集合已经由 NOT IN 表达；不 JOIN sys_user、不按账号维度二次过滤
    expect(sql).not.toContain('CASE rt.client_type')
    expect(sql).not.toContain("WHEN 'miniapp' THEN 'app'")
    expect(sql).not.toContain('sys_user')
    expect(sql).toContain('rt.client_type NOT IN (')
  })

  it('user/device 过滤参数接在合法端占位符之后（索引不冲突）', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({
      userId: '22222222-2222-4222-8222-222222222222',
      deviceId: 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })

    const call = calls[0]
    expect(call?.params).toContain('22222222222242228222222222222222')
    expect(call?.params).toContain('d1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    expect(call?.sql).toContain(`$${ClientTypeList.length + 1}`)
    expect(call?.sql).toContain(`$${ClientTypeList.length + 2}`)
  })

  it('合法端行不会被 SQL 选中：谓词只有 revoked / expired / client_type NOT IN', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    expect(sql.match(/rt\.client_type\s+NOT\s+IN/g)?.length).toBe(1)
    expect(sql).toContain('rt.client_type NOT IN (')
    expect(sql).toContain('rt.revoked = false')
    expect(sql).toContain('rt.expired_at > now()')
  })

  it('getActiveStats 按行值分组：四端会话进入 byClientType', async () => {
    const { repository } = createRepository([
      { clientType: 'admin-web', count: 2 },
      { clientType: 'miniapp', count: 3 },
      { clientType: 'mobile-app', count: 1 },
      { clientType: 'miniapp', count: 1 },
    ])

    const stats = await repository.getActiveStats()

    expect(stats.total).toBe(7)
    expect(stats.byClientType.miniapp).toBe(4)
    expect(stats.byClientType['mobile-app']).toBe(1)
    expect(Object.keys(stats).sort()).toEqual(['byClientType', 'total'])
  })

  it('listRevokedForSessionKeyRetry 只读 forceQuitOnline 且 session_id 非空、带待清理标记的历史撤销行', async () => {
    const { repository, calls } = createRepository([{ id: 'r1', sessionId: 's1' }], (sql) =>
      sql.includes('revoked = true') ? [{ id: 'r1', sessionId: 's1' }] : [],
    )

    const rows = await repository.listRevokedForSessionKeyRetry({})

    expect(rows).toEqual([{ id: 'r1', sessionId: 's1' }])
    const sql = calls[0]?.sql ?? ''
    expect(sql).toContain('rt.revoked = true')
    expect(sql).toContain('rt.revoke_reason = $1')
    expect(sql).toContain('rt.session_id IS NOT NULL')
    expect(sql).toContain('rt.legacy_session_cleanup_pending = true')
    expect(sql).toContain('ORDER BY rt.created_at ASC, rt.id ASC')
    expect(sql).toContain('LIMIT $2')
    expect(calls[0]?.params[0]).toBe(WalnutAdminConstRevokeRTType.forceQuitOnline)
    expect(calls[0]?.params[1]).toBe(SESSION_KEY_RETRY_BATCH_SIZE)
  })

  it('listRevokedForSessionKeyRetry 支持 (created_at, id) 游标分页（覆盖 >1000 行）', async () => {
    const { repository, calls } = createRepository([], () => [])

    await repository.listRevokedForSessionKeyRetry(
      {},
      {
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        id: '11111111-1111-4111-8111-111111111111',
      },
      500,
    )

    const call = calls[0]
    expect(call?.sql).toContain('(rt.created_at, rt.id) > ($2::timestamptz, $3::uuid)')
    expect(call?.params.slice(1)).toEqual([
      new Date('2026-01-01T00:00:00.000Z'),
      '11111111-1111-4111-8111-111111111111',
      500,
    ])
  })

  it('clearSessionKeyCleanupPending 批量清标记且空列表不查库', async () => {
    const { repository, calls } = createRepository()

    await repository.clearSessionKeyCleanupPending([])
    expect(calls).toHaveLength(0)

    await repository.clearSessionKeyCleanupPending([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ])
    expect(calls[0]?.sql).toContain('SET legacy_session_cleanup_pending = false')
    expect(calls[0]?.params[0]).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ])
  })
})

describe('sessionMaintenanceBasicRepository：管理通道 preflight', () => {
  class FakeDataSource {
    isInitialized = false
    destroy = vi.fn(async () => undefined)
    query: ReturnType<typeof vi.fn>
    manager: { query: ReturnType<typeof vi.fn> }

    constructor(privileges: Array<{ role: string; rolbypassrls: boolean; rolsuper: boolean }>) {
      this.query = vi.fn(async () => privileges)
      this.manager = { query: this.query }
    }

    async initialize() {
      this.isInitialized = true
      return this
    }
  }

  class HarnessRepository extends SessionMaintenanceBasicRepository {
    constructor(
      appDataSource: unknown,
      config: unknown,
      private readonly fake: FakeDataSource,
    ) {
      super(appDataSource as never, config as never)
    }

    protected override createAdminDataSource(): DataSource {
      return this.fake as unknown as DataSource
    }
  }

  function createHarness(
    privileges: Array<{ role: string; rolbypassrls: boolean; rolsuper: boolean }>,
  ) {
    const fake = new FakeDataSource(privileges)
    const config = {
      get: (key: string) => {
        if (key === 'DATABASE_PG_USER') return 'walnut_admin'
        if (key === 'DATABASE_PG_PASS') return 'secret'
        return undefined
      },
    }
    const repository = new HarnessRepository(
      { options: { host: 'localhost', port: 5432, database: 'walnut_test' } },
      config,
      fake,
    )
    return { repository, fake }
  }

  it('角色既非 superuser 也无 BYPASSRLS → 受控报错并销毁连接（不静默空清理）', async () => {
    const { repository, fake } = createHarness([
      { role: 'walnut_app', rolbypassrls: false, rolsuper: false },
    ])

    await expect(repository.getTargetInfo()).rejects.toThrow(/BYPASSRLS|SUPERUSER/)
    expect(fake.destroy).toHaveBeenCalledTimes(1)
  })

  it('管理角色拥有 BYPASSRLS 或 SUPERUSER 任一 → 放行并返回 role', async () => {
    for (const privileges of [
      [{ role: 'walnut_admin', rolbypassrls: true, rolsuper: false }],
      [{ role: 'postgres', rolbypassrls: false, rolsuper: true }],
    ]) {
      const { repository, fake } = createHarness(privileges)
      await expect(repository.getTargetInfo()).resolves.toMatchObject({
        host: 'localhost',
        port: 5432,
        database: 'walnut_test',
        role: privileges[0]?.role,
      })
      expect(fake.destroy).not.toHaveBeenCalled()
    }
  })

  it('assertMaintenanceDataSourcePrivileges 纯函数：查 pg_roles 当前角色', async () => {
    const query = vi.fn(async (_sql: string) => [
      { role: 'walnut_admin', rolbypassrls: true, rolsuper: false },
    ])
    await expect(
      assertMaintenanceDataSourcePrivileges({ manager: { query } } as never),
    ).resolves.toEqual({ role: 'walnut_admin', rolbypassrls: true, rolsuper: false })
    expect(String(query.mock.calls[0]?.[0])).toContain('pg_roles')
  })
})

describe('sessionMaintenanceBasicRepository：连接选项 parity', () => {
  it('继承运行时 SSL / extra(statement_timeout) / 超时 / 应用名 / poolSize，但覆盖凭据且不继承实体', () => {
    const ssl = { rejectUnauthorized: false }
    const options = buildMaintenanceAdminDataSourceOptions(
      {
        host: 'db.internal',
        port: 5432,
        database: 'walnut_pg',
        ssl,
        extra: { statement_timeout: 15_000 },
        connectTimeoutMS: 5_000,
        applicationName: 'walnut-maintenance',
        poolSize: 2,
      },
      'walnut_admin',
      'admin-password',
    )

    expect(options).toMatchObject({
      type: 'postgres',
      host: 'db.internal',
      port: 5432,
      database: 'walnut_pg',
      username: 'walnut_admin',
      password: 'admin-password',
      ssl,
      extra: { statement_timeout: 15_000 },
      connectTimeoutMS: 5_000,
      applicationName: 'walnut-maintenance',
      poolSize: 2,
      entities: [],
      synchronize: false,
      migrations: [],
      logging: ['error'],
    })
  })

  it('未配置的 SSL / extra 不写入空对象（保持默认连接行为）', () => {
    const options = buildMaintenanceAdminDataSourceOptions(
      { host: 'localhost', port: 5432, database: 'walnut_test' },
      'walnut_admin',
      'admin-password',
    )

    expect(options).not.toHaveProperty('ssl')
    expect(options).not.toHaveProperty('extra')
    expect(options).not.toHaveProperty('connectTimeoutMS')
  })
})
