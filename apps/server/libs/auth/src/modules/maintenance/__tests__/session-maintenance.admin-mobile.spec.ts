import { describe, expect, it, vi } from 'vitest'
import { SessionMaintenanceBasicRepository } from '../session-maintenance.basic.repository'

/**
 * `admin-mobile` 不得被存量维护任务当成「遗留端」清掉。
 *
 * 判据（K7a）：`listLegacy` 的 `NOT IN` 含 `admin-mobile`；realm 判据只剩
 * `rt.realm <> u.realm`，**不再**有 `CASE rt.client_type` 推导 —— admin 账号的
 * miniapp 行（realm 一致）不得被误杀。
 * `getActiveStats` 按行值 GROUP BY，admin-mobile 自动进入 byClientType。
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

describe('sessionMaintenanceBasicRepository：admin-mobile 不是遗留端', () => {
  it('listLegacy 的 NOT IN 值集包含 admin-mobile（五端）', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    expect(sql).toContain(
      "rt.client_type NOT IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')",
    )
  })

  it('listLegacy 不再从 client_type 推导 realm：只有 rt.realm <> u.realm', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    // K7a：realm 权威是账号；任何 CASE / 推导比较都意味着旧语义回来了
    expect(sql).not.toContain('CASE rt.client_type')
    expect(sql).not.toContain("WHEN 'miniapp' THEN 'app'")
    expect(sql).toContain('rt.realm <> u.realm')

    // 四端旧值集不得残留（漏改一个字符就会把 admin-mobile 当 legacy 清掉）
    expect(sql).not.toContain(
      "rt.client_type NOT IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')",
    )
  })

  it('admin 账号 × miniapp 行不会被 SQL 选中（realm 一致）', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    // 唯一 realm 条件是「行 realm ≠ 用户 realm」：admin×miniapp 两列都是 admin，
    // 该条件为 false；ct 在合法五端内，NOT IN 也为 false → 不被清理。
    expect(sql.match(/rt\.realm\s*<>\s*u\.realm/g)?.length).toBe(1)
    expect(sql).not.toMatch(/rt\.realm\s*<>\s*\(/)
    expect(sql).toContain(
      "rt.client_type NOT IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')",
    )
  })

  it('getActiveStats 按行值分组：admin-mobile 会话进入 byClientType / byRealm', async () => {
    const { repository } = createRepository([
      { clientType: 'admin-web', realm: 'admin', count: 2 },
      { clientType: 'admin-mobile', realm: 'admin', count: 3 },
      { clientType: 'miniapp', realm: 'app', count: 1 },
    ])

    const stats = await repository.getActiveStats()

    expect(stats.total).toBe(6)
    expect(stats.byClientType['admin-mobile']).toBe(3)
    expect(stats.byRealm).toEqual({ admin: 5, app: 1 })
  })
})
