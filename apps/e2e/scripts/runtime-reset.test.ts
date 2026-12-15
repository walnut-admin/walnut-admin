/**
 * `scripts/runtime-reset.ts` 的角色幂等路径。
 *
 * 为什么值得钉：全新 CI 集群上 `walnut_app` 不存在，基线 restore 在 pg_restore 前必须建号；
 * 本地常驻栈 / 重复 restore 上角色已存在，必须只 ALTER（不能重建 / 丢属性）。两条路径共用
 * 同一个 `resetRuntimeRolePassword`，用假 Client 钉住发出去的 SQL 形态。
 */
import type { Client } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { E2E_PG_APP_PASS, E2E_PG_APP_USER } from './env.ts'
import { resetRuntimeRolePassword } from './runtime-reset.ts'

function createFakeClient(roleExists: boolean): { client: Client; queries: string[] } {
  const queries: string[] = []
  const query = vi.fn(async (sql: string) => {
    queries.push(sql)
    if (sql.includes('FROM pg_roles')) {
      return { rows: [{ role_exists: roleExists }] }
    }
    return { rows: [] }
  })
  return { client: { query } as unknown as Client, queries }
}

const expectedAlter = `ALTER ROLE "${E2E_PG_APP_USER}" WITH LOGIN PASSWORD '${E2E_PG_APP_PASS}'`

describe('resetRuntimeRolePassword', () => {
  it('角色不存在（全新集群）⇒ 先 CREATE（LOGIN + RLS 最小权限属性）再 ALTER 口令', async () => {
    const { client, queries } = createFakeClient(false)

    await resetRuntimeRolePassword(client)

    expect(queries).toHaveLength(3)
    expect(queries[0]).toContain('FROM pg_roles')
    expect(queries[1]).toContain(`CREATE ROLE "${E2E_PG_APP_USER}"`)
    expect(queries[1]).toContain('LOGIN')
    expect(queries[1]).toContain('NOSUPERUSER')
    expect(queries[1]).toContain('NOBYPASSRLS')
    expect(queries[1]).toContain(`PASSWORD '${E2E_PG_APP_PASS}'`)
    expect(queries[2]).toBe(expectedAlter)
  })

  it('角色已存在（本地常驻栈 / 重复 restore）⇒ 幂等：不重建，只 ALTER 口令', async () => {
    const { client, queries } = createFakeClient(true)

    await resetRuntimeRolePassword(client)

    expect(queries).toHaveLength(2)
    expect(queries.some((sql) => sql.includes('CREATE ROLE'))).toBe(false)
    expect(queries[1]).toBe(expectedAlter)
  })
})
