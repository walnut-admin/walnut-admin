import { describe, expect, it, vi } from 'vitest'
import { SessionMaintenanceBasicRepository } from '../session-maintenance.basic.repository'

/**
 * `admin-mobile` 不得被存量维护任务当成「遗留端」清掉。
 *
 * 判据：`listLegacy` 的 `NOT IN` 含 `admin-mobile`、`CASE` 显式映射到 admin realm；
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

  it('listLegacy 的 CASE 把 admin-mobile 显式映射到 admin realm', async () => {
    const { repository, calls } = createRepository()

    await repository.listLegacy({})

    const sql = calls[0]?.sql ?? ''
    // 显式分支（不依赖 ELSE）—— 未来如果 ELSE 被改成 app 或删掉，这里先红
    expect(sql).toContain("WHEN 'admin-mobile' THEN 'admin'")
    // 四端旧值集不得残留（漏改一个字符就会把 admin-mobile 当 legacy 清掉）
    expect(sql).not.toContain(
      "rt.client_type NOT IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')",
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
