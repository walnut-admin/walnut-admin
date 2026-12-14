import { describe, expect, it, vi } from 'vitest'
import { SessionMaintenanceBasicRepository } from '../session-maintenance.basic.repository'

/**
 * K7c：admin×miniapp / admin×mobile-app 新会话不得被存量维护任务当成「遗留端」清掉。
 *
 * 判据（K7a）：`listLegacy` 的 `NOT IN` 只含四端；realm 判据只剩
 * `rt.realm <> u.realm`，**不再**有 `CASE rt.client_type` 推导 —— admin 账号的
 * miniapp / mobile-app 行（realm 一致）不得被误杀。
 * `getActiveStats` 按行值 GROUP BY，新端自动进入 byClientType。
 * 单测不连 PG：管理通道用假 manager，只钉 SQL 形状与聚合；真实库行为由
 * `auth.policy-schema.pg.int-spec.ts` 的 CHECK / 种子断言兜底。
 */

interface IQueryCall {
  sql: string
  params: unknown[]
}

function createRepository(rows: Array<Record<string, unknown>> = []) {
  const calls: IQueryCall[] = []
  const manager = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params })
      return sql.includes('GROUP BY client_type, realm') ? rows : []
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

const LEGAL_CLIENT_TYPE_SQL =
  "rt.client_type NOT IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')"

describe('sessionMaintenanceBasicRepository：原生载体不是遗留端', () => {
  it('listLegacy 的 NOT IN 值集是四端，且不含已移除的 admin-mobile', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    expect(sql).toContain(LEGAL_CLIENT_TYPE_SQL)
    expect(sql).not.toContain('admin-mobile')
  })

  it('listLegacy 不再从 client_type 推导 realm：只有 rt.realm <> u.realm', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    // K7a：realm 权威是账号；任何 CASE / 推导比较都意味着旧语义回来了
    expect(sql).not.toContain('CASE rt.client_type')
    expect(sql).not.toContain("WHEN 'miniapp' THEN 'app'")
    expect(sql).toContain('rt.realm <> u.realm')
  })

  it('admin 账号 × miniapp / mobile-app 行不会被 SQL 选中（realm 一致）', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    // 唯一 realm 条件是「行 realm ≠ 用户 realm」：admin×miniapp 两列都是 admin，
    // 该条件为 false；ct 在合法四端内，NOT IN 也为 false → 不被清理。
    expect(sql.match(/rt\.realm\s*<>\s*u\.realm/g)?.length).toBe(1)
    expect(sql).not.toMatch(/rt\.realm\s*<>\s*\(/)
    expect(sql).toContain(LEGAL_CLIENT_TYPE_SQL)
  })

  it('getActiveStats 按行值分组：admin×miniapp / mobile-app 会话进入 byClientType / byRealm', async () => {
    const { repository } = createRepository([
      { clientType: 'admin-web', realm: 'admin', count: 2 },
      { clientType: 'miniapp', realm: 'admin', count: 3 },
      { clientType: 'mobile-app', realm: 'admin', count: 1 },
      { clientType: 'miniapp', realm: 'app', count: 1 },
    ])

    const stats = await repository.getActiveStats()

    expect(stats.total).toBe(7)
    expect(stats.byClientType.miniapp).toBe(4)
    expect(stats.byClientType['mobile-app']).toBe(1)
    expect(stats.byRealm).toEqual({ admin: 6, app: 1 })
  })
})
