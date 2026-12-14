import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DataSource } from 'typeorm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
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
 * - visitor 兜底 UUID 不是手写死值，必须与 `db/seed/sys_role.json` 的 visitor 行一致；
 * - 第 2 个用例会**真实删除 seed root**：`fileParallelism: false` 串行跑文件，afterEach 必须
 *   把规范行（固定 UUID）补回，否则「root 缺失」会污染后续 spec 的 beforeAll；已存在时 no-op。
 */

const ROOT_ROLE_WHERE = "role_name = 'root' AND realm = 'admin'"

interface SeedRoleRow {
  id: string
  role_name: string
  realm?: string
  description: string | null
  sort_order: number | null
  status: boolean
  data_scope: number
  created_at: string
  updated_at: string
}

let seedRolesCache: SeedRoleRow[] | undefined

function readSeedRoles(): SeedRoleRow[] {
  seedRolesCache ??= JSON.parse(
    readFileSync(resolve(process.cwd(), 'db/seed/sys_role.json'), 'utf8'),
  ) as SeedRoleRow[]
  return seedRolesCache
}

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

  // 第 2 个用例会真实删除 seed root；deleted.recycle / device.user-device.monitor 的
  // beforeAll 要求内置 root 存在，串行跑文件时必须在这里补回，否则污染后续 spec
  afterEach(async () => {
    await restoreSeedRootRole()
  })

  async function rootRoleRows(): Promise<Array<{ id: string }>> {
    return pgDataSource.query(`SELECT id FROM sys_role WHERE ${ROOT_ROLE_WHERE}`)
  }

  /**
   * 把 seed 的规范 root 行（含固定 UUID）补回 sys_role。root 已存在时 no-op。
   * `(realm, role_name)` 唯一约束：正常调用点都发生在 root 行已被清空之后，
   * INSERT 仍带 ON CONFLICT DO NOTHING 兜底重入。
   */
  async function restoreSeedRootRole(): Promise<void> {
    if ((await rootRoleRows()).length > 0) return

    const seed = readSeedRoles().find((role) => role.role_name === 'root' && role.realm === 'admin')
    if (seed === undefined) throw new Error('db/seed/sys_role.json 应包含 root/admin 角色')

    await pgDataSource.query(
      `INSERT INTO sys_role
         (id, role_name, realm, description, sort_order, status, data_scope, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (realm, role_name) DO NOTHING`,
      [
        seed.id,
        seed.role_name,
        seed.realm ?? 'admin',
        seed.description,
        seed.sort_order,
        seed.status,
        seed.data_scope,
        seed.created_at,
        seed.updated_at,
      ],
    )
  }

  /** 模拟 seed 层：root 行不存在时补一行（不覆盖已有行） */
  async function ensureRootRoleExists(): Promise<string> {
    await restoreSeedRootRole()
    const id = (await rootRoleRows())[0]?.id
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
    const seedVisitor = readSeedRoles().find((role) => role.role_name === 'visitor')
    expect(seedVisitor).toBeDefined()
    expect(WALNUT_DEFAULT_VISITOR_ROLE_UUID).toBe(seedVisitor!.id)
  })
})
