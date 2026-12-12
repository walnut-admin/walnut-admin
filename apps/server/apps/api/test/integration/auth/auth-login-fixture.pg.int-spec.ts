import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DataSource } from 'typeorm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanupRootUserFixture,
  registerRootUserFixture,
  WALNUT_DEFAULT_VISITOR_ROLE_UUID,
} from '../../api/helpers/auth-login'
import { createApiApp, getWalnutPgAdminDataSource } from '../../api/helpers/create-api-app'

/**
 * `registerRootUserFixture` 的**隔离语义**（fixture 删除 seed root / 顺序依赖）：
 * - 集成库有 seed `root` 角色时，fixture 复用该行，但 `rootRoleCreated=false` ——
 *   调用方的清理绝不能删掉 seed 行（多个 spec 的 afterAll 都删它 → 后续 spec 看不到 seed root）；
 * - seed root 缺失（上一个 run 异常退出 / 乱序执行）时，fixture 自建一行并标记所有权，
 *   清理只删**自建且已无 junction 引用**的行 —— 单文件重跑 / 乱序都不依赖 seed root；
 * - visitor 兜底 UUID 不是手写死值，必须与 `db/seed/sys_role.json` 的 visitor 行一致。
 */

const ROOT_ROLE_WHERE = "role_name = 'root' AND realm = 'admin'"

describe('auth-login fixture isolation (on real PG)', () => {
  let app: NestExpressApplication
  let pgDataSource: DataSource

  beforeAll(async () => {
    app = await createApiApp()
    pgDataSource = getWalnutPgAdminDataSource(app)
  })

  afterAll(async () => {
    await app.close()
  })

  async function rootRoleRows(): Promise<Array<{ id: string }>> {
    return pgDataSource.query(`SELECT id FROM sys_role WHERE ${ROOT_ROLE_WHERE}`)
  }

  /** 模拟 seed 层：root 行不存在时补一行（不覆盖已有行） */
  async function ensureRootRoleExists(): Promise<string> {
    await pgDataSource.query(
      `INSERT INTO sys_role (role_name, realm) VALUES ('root', 'admin')
       ON CONFLICT (realm, role_name) DO NOTHING`,
    )
    const rows = await rootRoleRows()
    const id = rows[0]?.id
    if (id === undefined) throw new Error('root role should exist')
    return id
  }

  async function deleteUser(userId: string): Promise<void> {
    await pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
  }

  it('seed root 存在：fixture 复用且 rootRoleCreated=false；cleanup 不删 seed 行', async () => {
    const seedRootId = await ensureRootRoleExists()

    const fixture = await registerRootUserFixture(app, pgDataSource, 'fixture-seed-root')
    expect(fixture.roleId).toBe(seedRootId)
    expect(fixture.rootRoleCreated).toBe(false)

    await deleteUser(fixture.userId)
    await cleanupRootUserFixture(pgDataSource, fixture)

    // 关键负对照：cleanup 后 sed root 仍在（旧实现 afterAll 的 DELETE FROM sys_role 会删掉它）
    expect(await rootRoleRows()).toEqual([{ id: seedRootId }])
  })

  it('root 缺失：fixture 自建并标记所有权；cleanup 只删自建行，重跑仍可创建', async () => {
    await pgDataSource.query(`DELETE FROM sys_role WHERE ${ROOT_ROLE_WHERE}`)
    expect(await rootRoleRows()).toHaveLength(0)

    const first = await registerRootUserFixture(app, pgDataSource, 'fixture-own-root')
    expect(first.rootRoleCreated).toBe(true)
    expect(await rootRoleRows()).toEqual([{ id: first.roleId }])

    await deleteUser(first.userId)
    await cleanupRootUserFixture(pgDataSource, first)
    expect(await rootRoleRows()).toHaveLength(0)

    // 单文件重跑 / 乱序：没有 seed root 也能再次自建
    const second = await registerRootUserFixture(app, pgDataSource, 'fixture-own-root-again')
    expect(second.rootRoleCreated).toBe(true)

    await deleteUser(second.userId)
    await cleanupRootUserFixture(pgDataSource, second)
    expect(await rootRoleRows()).toHaveLength(0)
  })

  it('visitor 兜底 UUID 与 seed 的 visitor 行一致（不再依赖散落的手写值）', async () => {
    const seedRoles = JSON.parse(
      readFileSync(resolve(process.cwd(), 'db/seed/sys_role.json'), 'utf8'),
    ) as Array<{ id: string; role_name: string }>

    const seedVisitor = seedRoles.find((role) => role.role_name === 'visitor')
    expect(seedVisitor).toBeDefined()
    expect(WALNUT_DEFAULT_VISITOR_ROLE_UUID).toBe(seedVisitor!.id)
  })
})
