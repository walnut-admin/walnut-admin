import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { LegacyRealmDatabase } from '../helpers/legacy-realm-fixture'
import { UnifyAccountAuthorization2026122700000 } from '../../../migrations/20261227-UnifyAccountAuthorization'
import {
  ConvergeLegacyRealm2026122800000,
  SEED_OWNED_MENU_IDS,
  SEED_OWNED_ROLE_IDS,
} from '../../../migrations/20261228-ConvergeLegacyRealm'
import {
  createLegacyRealmDatabase,
  createPgDataSource,
  currentMigrationsGlob,
  dropLegacyRealmDatabase,
  legacyFixtureRoot,
  seedCurrentRealmFixture,
  seedLegacyRealmFixture,
} from '../helpers/legacy-realm-fixture'

/**
 * v0.4.5 前向迁移的真实旧库回归。
 *
 * fixture 不是“把最终库改坏”：schema.sql / ledger.sql 是从真实 v0.4.2 镜像的 36 个旧迁移
 * 跑完并装入 v0.4.2 原始 seed 后导出的快照。旧 seed 自带两条 Shared、5 组跨 realm 权限码、
 * 6 条后来被最终 seed 淘汰的 app-realm 行；旧迁移账本含 179355（最终链已删除）。
 */

interface LegacyMenuRow {
  id: string
  pid: string | null
  type: string
  path: string | null
  name: string | null
  title: string | null
  component: string | null
  permission: string | null
  status: boolean
  is_show: boolean
  sort_order: number | null
}

interface LegacyRoleRow {
  id: string
  role_name: string
  status: boolean
  data_scope: number
}

interface LegacyRoleMenuRow {
  role_id: string
  menu_id: string
}

interface CurrentSeedMenuRow {
  id: string
  name: string | null
  permission: string | null
}

interface CurrentSeedRoleRow {
  id: string
  role_name: string
}

/** v0.4.2 app realm 下 6 条已被最终模型淘汰的重复菜单 → 最终标准菜单 ID。 */
const BUILTIN_MENU_MAP: Readonly<Record<string, string>> = {
  '7eb3a251-7d53-5400-bf63-c47c1da30a4f': '185577be-b5c0-50fb-aa44-32a1eca73595',
  '21afa202-25d1-4c36-99c8-f3c57cc375ae': '51e5472a-64ec-5f7a-b45e-1f67a16a989c',
  '25ec309a-fd2a-440a-85db-2695dc644f34': '605e447f-1cdd-50bc-b017-2084672ec27d',
  'a03ce6b3-bb0b-4094-8e62-2087ade8f762': 'a4ffc90c-0c11-5fe8-b0ba-3c2fa23d5eba',
  '80573cb5-59a4-4b2c-a943-1315760aeae8': '8aab17c3-6b6e-5480-845f-2fcc489ab2d5',
  'a5d737fa-0c22-4761-8759-5516dd9d9cb0': '753eceee-ff20-41e5-a318-5b58a6683d81',
}

const BUILTIN_APP_USER_PERMISSIONS = [
  'app:shared:ali:sts',
  'app:shared:area:children:list',
  'app:shared:area:feedback:list',
  'app:shared:vendor:keys',
  'system:user:updateProfile',
] as const

function readLegacyJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(legacyFixtureRoot(), 'seed', file), 'utf8')) as T
}

function readCurrentSeedJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'db/seed', file), 'utf8')) as T
}

async function queryRows<T>(fixture: LegacyRealmDatabase, sql: string, params: unknown[] = []) {
  const ds = createPgDataSource(fixture.pg, fixture.databaseName)
  await ds.initialize()
  try {
    return await ds.query<T[]>(sql, params)
  } finally {
    await ds.destroy()
  }
}

async function withMigrationsDataSource<T>(
  fixture: LegacyRealmDatabase,
  fn: (ds: ReturnType<typeof createPgDataSource>) => Promise<T>,
): Promise<T> {
  const ds = createPgDataSource(fixture.pg, fixture.databaseName, {
    migrations: currentMigrationsGlob(),
    logging: true,
  })
  await ds.initialize()
  try {
    return await fn(ds)
  } finally {
    await ds.destroy()
  }
}

function pickLegacyMenu(row: LegacyMenuRow): LegacyMenuRow {
  return {
    id: row.id,
    pid: row.pid ?? null,
    type: row.type,
    path: row.path ?? null,
    name: row.name ?? null,
    title: row.title ?? null,
    component: row.component ?? null,
    permission: row.permission ?? null,
    status: row.status,
    is_show: row.is_show,
    sort_order: row.sort_order ?? null,
  }
}

async function assertFinalSchema(fixture: LegacyRealmDatabase): Promise<void> {
  const realmColumns = await queryRows<{ n: number }>(
    fixture,
    `SELECT count(*)::int AS n
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND column_name = 'realm'
        AND table_name IN
          ('sys_user','sys_role','sys_menu','sys_log_auth','auth_refresh_token','auth_client_policy')`,
  )
  expect(realmColumns[0]?.n).toBe(0)

  const flags = await queryRows<{
    column_name: string
    data_type: string
    is_nullable: string
    column_default: string | null
  }>(
    fixture,
    `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'sys_role'
        AND column_name IN ('is_super','is_read_only','require_mfa','is_protected')
      ORDER BY column_name`,
  )
  expect(flags).toEqual([
    {
      column_name: 'is_protected',
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'false',
    },
    {
      column_name: 'is_read_only',
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'false',
    },
    {
      column_name: 'is_super',
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'false',
    },
    {
      column_name: 'require_mfa',
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'true',
    },
  ])

  const oldIndexes = await queryRows<{ indexname: string }>(
    fixture,
    `SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN
          ('uq_menu_realm_name','idx_sys_menu_realm','uq_sys_role_realm_name',
           'idx_sys_role_realm','idx_sys_user_realm','uq_client_policy_realm_client_type')
      ORDER BY indexname`,
  )
  expect(oldIndexes).toEqual([])

  const indexDefs = await queryRows<{ indexname: string; indexdef: string }>(
    fixture,
    `SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('uq_role_name','uq_menu_name','uq_menu_permission','uq_client_policy_client_type')
      ORDER BY indexname`,
  )
  expect(indexDefs.map((item) => item.indexname)).toEqual([
    'uq_client_policy_client_type',
    'uq_menu_name',
    'uq_menu_permission',
    'uq_role_name',
  ])
  const byName = Object.fromEntries(indexDefs.map((item) => [item.indexname, item.indexdef]))
  expect(byName.uq_role_name).toContain('ON public.sys_role USING btree (role_name)')
  expect(byName.uq_menu_name).toContain(
    'ON public.sys_menu USING btree (name) WHERE (name IS NOT NULL)',
  )
  expect(byName.uq_menu_permission).toContain(
    'ON public.sys_menu USING btree (permission) WHERE (permission IS NOT NULL)',
  )
  expect(byName.uq_client_policy_client_type).toContain(
    'ON public.auth_client_policy USING btree (client_type)',
  )
}

/** 迁移后的完整 public schema 必须与“全新库跑当前最终链”的结构逐项相等。 */
async function assertSchemaMatchesFreshChain(fixture: LegacyRealmDatabase): Promise<void> {
  const referenceDatabase = process.env.DATABASE_PG_NAME
  expect(referenceDatabase, '缺少本轮主集成库名').toBeTruthy()
  if (referenceDatabase === undefined) return
  const reference: LegacyRealmDatabase = { databaseName: referenceDatabase, pg: fixture.pg }

  const queries = {
    columns: `SELECT table_name,column_name,data_type,udt_name,is_nullable,
                     column_default,character_maximum_length
                FROM information_schema.columns
               WHERE table_schema = 'public'
               ORDER BY table_name,ordinal_position`,
    // 不从 pg_dump 还原的 fixture 会被 PostgreSQL 重新 deparse 等价表达式（如显式 ::text）；
    // 这里比结构/名称/唯一性，受影响索引的谓词形状由 assertFinalSchema 精确断言。
    indexes: `SELECT c.relname AS tablename, i.relname AS indexname, am.amname AS method,
                     ix.indisunique AS is_unique, ix.indisprimary AS is_primary
                FROM pg_class c
                JOIN pg_index ix ON ix.indrelid = c.oid
                JOIN pg_class i ON i.oid = ix.indexrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                JOIN pg_am am ON am.oid = i.relam
               WHERE n.nspname = 'public'
               ORDER BY c.relname,i.relname`,
    constraints: `SELECT c.relname AS table_name, con.conname, con.contype AS constraint_type,
                         con.convalidated AS validated, con.condeferrable AS deferrable,
                         con.condeferred AS deferred
                    FROM pg_constraint con
                    JOIN pg_class c ON c.oid = con.conrelid
                    JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'public'
                   ORDER BY c.relname,con.conname`,
    policies: `SELECT tablename,policyname,cmd,roles
                 FROM pg_policies WHERE schemaname = 'public'
                ORDER BY tablename,policyname`,
  }

  for (const [label, sql] of Object.entries(queries)) {
    const [actual, expected] = await Promise.all([
      queryRows<Record<string, unknown>>(fixture, sql),
      queryRows<Record<string, unknown>>(reference, sql),
    ])
    expect(actual, label).toEqual(expected)
  }
}

async function assertBuiltinSeedConverged(fixture: LegacyRealmDatabase): Promise<void> {
  const oldMenus = readLegacyJson<LegacyMenuRow[]>('sys_menu.json')
  const oldRoles = readLegacyJson<LegacyRoleRow[]>('sys_role.json')
  const oldRoleMenus = readLegacyJson<LegacyRoleMenuRow[]>('sys_role_menu.json')
  const expectedMenus = oldMenus.filter((row) => !(row.id in BUILTIN_MENU_MAP))

  expect(oldMenus).toHaveLength(194)
  expect(expectedMenus).toHaveLength(188)

  const menus = await queryRows<LegacyMenuRow>(
    fixture,
    `SELECT id,pid,type,path,name,title,component,permission,status,is_show,sort_order
       FROM sys_menu ORDER BY id`,
  )
  expect(menus).toHaveLength(188)
  expect(new Set(menus.map((row) => row.id))).toEqual(new Set(expectedMenus.map((row) => row.id)))
  const expectedById = new Map(expectedMenus.map((row) => [row.id, pickLegacyMenu(row)]))
  for (const menu of menus) {
    expect(pickLegacyMenu(menu), menu.id).toEqual(expectedById.get(menu.id))
  }

  const obsolete = await queryRows<{ id: string }>(
    fixture,
    'SELECT id FROM sys_menu WHERE id IN (SELECT unnest($1::uuid[]))',
    [Object.keys(BUILTIN_MENU_MAP)],
  )
  expect(obsolete).toEqual([])

  const dupNames = await queryRows<{ name: string }>(
    fixture,
    `SELECT name FROM sys_menu WHERE name IS NOT NULL GROUP BY name HAVING count(*) > 1`,
  )
  const dupPermissions = await queryRows<{ permission: string }>(
    fixture,
    `SELECT permission FROM sys_menu WHERE permission IS NOT NULL
      GROUP BY permission HAVING count(*) > 1`,
  )
  expect(dupNames).toEqual([])
  expect(dupPermissions).toEqual([])

  const roles = await queryRows<
    LegacyRoleRow & {
      is_super: boolean
      is_read_only: boolean
      require_mfa: boolean
      is_protected: boolean
    }
  >(
    fixture,
    `SELECT id,role_name,status,data_scope,is_super,is_read_only,require_mfa,is_protected
       FROM sys_role ORDER BY id`,
  )
  expect(roles.map((row) => row.id)).toEqual(oldRoles.map((row) => row.id).sort())
  const oldRoleById = new Map(oldRoles.map((row) => [row.id, row]))
  for (const role of roles) {
    const old = oldRoleById.get(role.id)
    expect(old, role.id).toBeDefined()
    expect(role.role_name).toBe(old?.role_name)
    expect(role.status).toBe(old?.status)
    expect(role.data_scope).toBe(old?.data_scope)
  }
  const flagsByRole = Object.fromEntries(
    roles.map((role) => [
      role.role_name,
      [role.is_super, role.is_read_only, role.require_mfa, role.is_protected],
    ]),
  )
  expect(flagsByRole).toMatchObject({
    root: [true, false, true, true],
    developer: [false, false, true, true],
    admin: [false, false, true, false],
    visitor: [false, true, true, false],
    'app-user': [false, false, false, false],
    'test-home': [false, false, true, false],
    'test-dashboard': [false, false, true, false],
  })

  const expectedRoleMenus = new Set(
    oldRoleMenus.map((row) => `${row.role_id}|${BUILTIN_MENU_MAP[row.menu_id] ?? row.menu_id}`),
  )
  const roleMenus = await queryRows<LegacyRoleMenuRow>(
    fixture,
    'SELECT role_id,menu_id FROM sys_role_menu ORDER BY role_id,menu_id',
  )
  expect(new Set(roleMenus.map((row) => `${row.role_id}|${row.menu_id}`))).toEqual(
    expectedRoleMenus,
  )
  expect(roleMenus).toHaveLength(234)

  const appUserPermissions = await queryRows<{ permission: string }>(
    fixture,
    `SELECT m.permission
       FROM sys_role_menu rm
       JOIN sys_role r ON r.id = rm.role_id
       JOIN sys_menu m ON m.id = rm.menu_id
      WHERE r.role_name = 'app-user' AND m.permission IS NOT NULL
      ORDER BY m.permission`,
  )
  expect(appUserPermissions.map((row) => row.permission)).toEqual(
    [...BUILTIN_APP_USER_PERMISSIONS].sort(),
  )

  const policies = await queryRows<{
    client_type: string
    allow_concurrent: boolean | null
    share_token: boolean | null
    max_sessions: number | null
    on_new_login: string | null
    replace_scope: string | null
    absolute_ttl_seconds: number | null
    require_device: boolean | null
    require_sign: boolean | null
    require_cap: boolean | null
    require_mfa: boolean | null
    status: boolean
    allowed_login_channels: string[] | null
    require_mfa_setup: boolean | null
  }>(
    fixture,
    `SELECT client_type,allow_concurrent,share_token,max_sessions,on_new_login,replace_scope,
            absolute_ttl_seconds,require_device,require_sign,require_cap,require_mfa,status,
            allowed_login_channels,require_mfa_setup
       FROM auth_client_policy ORDER BY client_type`,
  )
  expect(policies).toEqual([
    {
      client_type: 'admin-desktop',
      allow_concurrent: null,
      share_token: null,
      max_sessions: null,
      on_new_login: null,
      replace_scope: null,
      absolute_ttl_seconds: null,
      require_device: null,
      require_sign: null,
      require_cap: null,
      require_mfa: null,
      status: true,
      allowed_login_channels: null,
      require_mfa_setup: null,
    },
    {
      client_type: 'admin-web',
      allow_concurrent: null,
      share_token: null,
      max_sessions: null,
      on_new_login: null,
      replace_scope: null,
      absolute_ttl_seconds: null,
      require_device: null,
      require_sign: null,
      require_cap: null,
      require_mfa: null,
      status: true,
      allowed_login_channels: null,
      require_mfa_setup: null,
    },
    {
      client_type: 'miniapp',
      allow_concurrent: null,
      share_token: null,
      max_sessions: null,
      on_new_login: 'replace',
      replace_scope: null,
      absolute_ttl_seconds: null,
      require_device: null,
      require_sign: null,
      require_cap: null,
      require_mfa: null,
      status: true,
      allowed_login_channels: null,
      require_mfa_setup: null,
    },
    {
      client_type: 'mobile-app',
      allow_concurrent: null,
      share_token: null,
      max_sessions: null,
      on_new_login: null,
      replace_scope: null,
      absolute_ttl_seconds: null,
      require_device: null,
      require_sign: null,
      require_cap: null,
      require_mfa: null,
      status: true,
      allowed_login_channels: null,
      require_mfa_setup: null,
    },
  ])
}

describe('#38 内置 seed 权威集合', () => {
  it('菜单与角色 ID 集合覆盖当前 seed 全集，无遗漏/漂移', () => {
    const menus = readCurrentSeedJson<CurrentSeedMenuRow[]>('sys_menu.json')
    const roles = readCurrentSeedJson<CurrentSeedRoleRow[]>('sys_role.json')
    expect(SEED_OWNED_MENU_IDS).toHaveLength(menus.length)
    expect(SEED_OWNED_ROLE_IDS).toHaveLength(roles.length)
    expect(new Set(SEED_OWNED_MENU_IDS)).toEqual(new Set(menus.map((row) => row.id)))
    expect(new Set(SEED_OWNED_ROLE_IDS)).toEqual(new Set(roles.map((row) => row.id)))
  })
})

describe('legacy v0.4.2 realm fixture → v0.4.5 前向迁移', () => {
  let fixture: LegacyRealmDatabase

  beforeAll(async () => {
    fixture = await createLegacyRealmDatabase('seed')
    seedLegacyRealmFixture(fixture.databaseName)
  })

  afterAll(async () => {
    if (fixture !== undefined) await dropLegacyRealmDatabase(fixture)
  })

  it('#37 对 legacy 库整体 no-op，不留下半套列/索引', async () => {
    const ds = createPgDataSource(fixture.pg, fixture.databaseName)
    await ds.initialize()
    try {
      const qr = ds.createQueryRunner()
      await qr.connect()
      try {
        await expect(new UnifyAccountAuthorization2026122700000().up(qr)).resolves.toBeUndefined()
      } finally {
        await qr.release()
      }
      const flags = await ds.query(
        `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'sys_role'
              AND column_name IN ('is_super','is_read_only','require_mfa','is_protected')`,
      )
      expect(flags).toEqual([])
      const indexes = await ds.query(
        `SELECT indexname FROM pg_indexes
            WHERE schemaname = 'public'
              AND indexname IN ('uq_role_name','uq_menu_name','uq_menu_permission','uq_client_policy_client_type')`,
      )
      expect(indexes).toEqual([])
      const shared = await ds.query(`SELECT count(*)::int AS n FROM sys_menu WHERE name = 'Shared'`)
      expect(shared[0]?.n).toBe(2)
    } finally {
      await ds.destroy()
    }
  }, 120_000)

  it('#37+#38 在真实旧库上收敛；seed 可重放；再跑 #37/#38 幂等', async () => {
    const applied = await withMigrationsDataSource(fixture, async (ds) =>
      (await ds.runMigrations({ transaction: 'each' })).map((migration) => migration.name),
    )
    expect(applied).toEqual([
      'UnifyAccountAuthorization2026122700000',
      'ConvergeLegacyRealm2026122800000',
    ])

    await assertFinalSchema(fixture)
    await assertSchemaMatchesFreshChain(fixture)
    await assertBuiltinSeedConverged(fixture)

    // 部署在 migration 后跑当前 seed：两轮都不能撞唯一索引，且数据保持收敛。
    seedCurrentRealmFixture(fixture.databaseName)
    seedCurrentRealmFixture(fixture.databaseName)
    await assertFinalSchema(fixture)
    await assertBuiltinSeedConverged(fixture)

    const before = await queryRows<{
      menus: number
      roles: number
      role_menus: number
      policies: number
    }>(
      fixture,
      `SELECT (SELECT count(*) FROM sys_menu)::int AS menus,
                (SELECT count(*) FROM sys_role)::int AS roles,
                (SELECT count(*) FROM sys_role_menu)::int AS role_menus,
                (SELECT count(*) FROM auth_client_policy)::int AS policies`,
    )

    await withMigrationsDataSource(fixture, async (ds) => {
      const qr = ds.createQueryRunner()
      await qr.connect()
      try {
        await expect(new UnifyAccountAuthorization2026122700000().up(qr)).resolves.toBeUndefined()
        await expect(new UnifyAccountAuthorization2026122700000().up(qr)).resolves.toBeUndefined()
        await expect(new ConvergeLegacyRealm2026122800000().up(qr)).resolves.toBeUndefined()
        await expect(new ConvergeLegacyRealm2026122800000().up(qr)).resolves.toBeUndefined()
      } finally {
        await qr.release()
      }
    })

    const after = await queryRows<{
      menus: number
      roles: number
      role_menus: number
      policies: number
    }>(
      fixture,
      `SELECT (SELECT count(*) FROM sys_menu)::int AS menus,
                (SELECT count(*) FROM sys_role)::int AS roles,
                (SELECT count(*) FROM sys_role_menu)::int AS role_menus,
                (SELECT count(*) FROM auth_client_policy)::int AS policies`,
    )
    expect(after).toEqual(before)
    await assertFinalSchema(fixture)
    await assertBuiltinSeedConverged(fixture)

    // legacy 收敛库上的 revert 必须在 #38 down 显式失败，账本不得被删，更不能继续跑到 #37 down。
    await expect(
      withMigrationsDataSource(fixture, async (ds) => {
        await ds.undoLastMigration({ transaction: 'each' })
      }),
    ).rejects.toThrow(/irreversible on v0\.4\.2 legacy databases/)

    const ledger = await queryRows<{ name: string }>(
      fixture,
      `SELECT name FROM migrations
        WHERE name IN (
          'UnifyAccountAuthorization2026122700000',
          'ConvergeLegacyRealm2026122800000'
        )
        ORDER BY name`,
    )
    expect(ledger.map((row) => row.name)).toEqual([
      'ConvergeLegacyRealm2026122800000',
      'UnifyAccountAuthorization2026122700000',
    ])
    await assertFinalSchema(fixture)
    await assertBuiltinSeedConverged(fixture)
  }, 120_000)
})

describe('legacy 自定义重复行：保留业务数据、归并授权与策略配置', () => {
  let fixture: LegacyRealmDatabase
  const ids = {
    adminMenu: randomUUID(),
    appMenu: randomUUID(),
    customChild: randomUUID(),
    dupChild: randomUUID(),
    adminRole: randomUUID(),
    appRole: randomUUID(),
    childOnlyRole: randomUUID(),
  }

  beforeAll(async () => {
    fixture = await createLegacyRealmDatabase('custom')
    seedLegacyRealmFixture(fixture.databaseName)

    const ds = createPgDataSource(fixture.pg, fixture.databaseName)
    await ds.initialize()
    try {
      await ds.query(
        `INSERT INTO sys_menu
           (id,pid,type,path,name,title,permission,realm,status,is_show,sort_order)
         VALUES
           ($1, NULL, 'menu', 'custom-dup', 'CustomDup', 'CustomDup', 'custom:dup:read', 'admin', true, true, 1),
           ($2, NULL, 'menu', 'custom-dup', 'CustomDup', 'CustomDup', 'custom:dup:read', 'app', true, true, 2),
           ($3, '21afa202-25d1-4c36-99c8-f3c57cc375ae', 'menu', 'custom-child', 'CustomChild', 'CustomChild', 'custom:child:read', 'app', true, true, 3),
           ($4, $2, 'menu', 'custom-dup-child', 'CustomDupChild', 'CustomDupChild', 'custom:dup:child', 'app', true, true, 4)`,
        [ids.adminMenu, ids.appMenu, ids.customChild, ids.dupChild],
      )
      await ds.query(
        `INSERT INTO sys_role (id,role_name,realm,status,data_scope,description)
         VALUES
           ($1, 'custom-dup', 'admin', true, 1, 'admin custom role'),
           ($2, 'custom-dup', 'app', true, 1, 'app custom role'),
           ($3, 'child-only', 'admin', true, 1, 'child only role')`,
        [ids.adminRole, ids.appRole, ids.childOnlyRole],
      )
      await ds.query(
        `INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2), ($1, $3), ($4, $5)`,
        [ids.appRole, ids.appMenu, ids.customChild, ids.childOnlyRole, ids.dupChild],
      )
      // 同一 client_type 的旧 admin/app 两行各有显式配置；合并后两者都必须保留。
      await ds.query(
        `UPDATE auth_client_policy
            SET max_sessions = 7, updated_at = now() - interval '2 days'
          WHERE realm = 'admin' AND client_type = 'admin-web'`,
      )
      await ds.query(
        `UPDATE auth_client_policy
            SET share_token = true, updated_at = now() - interval '1 day'
          WHERE realm = 'app' AND client_type = 'admin-web'`,
      )
      // 启用行全 NULL + 更晚更新的停用行带显式配置：停用配置不得渗入启用策略。
      await ds.query(
        `UPDATE auth_client_policy
            SET status = true, max_sessions = NULL, share_token = NULL, require_mfa = NULL,
                on_new_login = NULL, require_cap = NULL, require_mfa_setup = NULL,
                updated_at = now() - interval '3 days'
          WHERE realm = 'admin' AND client_type = 'mobile-app'`,
      )
      await ds.query(
        `UPDATE auth_client_policy
            SET status = false, max_sessions = 9, share_token = true, require_mfa = true,
                on_new_login = 'replace', require_cap = false, require_mfa_setup = true,
                updated_at = now()
          WHERE realm = 'app' AND client_type = 'mobile-app'`,
      )
      // 全组停用：没有启用行可回退时，逐列保留停用行的显式配置，status 仍为 false。
      await ds.query(
        `UPDATE auth_client_policy
            SET status = false, max_sessions = 4, share_token = true, require_cap = NULL,
                updated_at = now() - interval '1 day'
          WHERE realm = 'admin' AND client_type = 'admin-desktop'`,
      )
      await ds.query(
        `UPDATE auth_client_policy
            SET status = false, require_cap = false, updated_at = now()
          WHERE realm = 'app' AND client_type = 'admin-desktop'`,
      )
    } finally {
      await ds.destroy()
    }
  })

  afterAll(async () => {
    if (fixture !== undefined) await dropLegacyRealmDatabase(fixture)
  })

  it('重名/重复权限按确定性规则归并，旧 app 子树与自定义数据不丢', async () => {
    await withMigrationsDataSource(fixture, async (ds) => {
      const applied = await ds.runMigrations({ transaction: 'each' })
      expect(applied.map((migration) => migration.name)).toEqual([
        'UnifyAccountAuthorization2026122700000',
        'ConvergeLegacyRealm2026122800000',
      ])
    })

    const menus = await queryRows<{
      id: string
      pid: string | null
      name: string | null
      permission: string | null
      status: boolean
      is_show: boolean
    }>(
      fixture,
      `SELECT id,pid,name,permission,status,is_show FROM sys_menu
          WHERE id IN ($1, $2, $3, $4) ORDER BY id`,
      [ids.adminMenu, ids.appMenu, ids.customChild, ids.dupChild],
    )
    const menuById = Object.fromEntries(menus.map((row) => [row.id, row]))
    expect(menuById[ids.adminMenu]).toMatchObject({
      name: 'CustomDup',
      permission: 'custom:dup:read',
      status: true,
      is_show: true,
    })
    expect(menuById[ids.appMenu]).toMatchObject({
      name: `CustomDup [legacy ${ids.appMenu}]`,
      permission: null,
      status: false,
      is_show: false,
    })
    // 旧 app Shared 根虽被淘汰，其下自定义子节点先改挂到 admin 标准根，再删旧根。
    expect(menuById[ids.customChild]).toMatchObject({
      pid: '51e5472a-64ec-5f7a-b45e-1f67a16a989c',
      name: 'CustomChild',
      permission: 'custom:child:read',
      status: true,
      is_show: true,
    })
    // 胜者非 element：重复权限 loser 的直接子节点改挂到 winner；子节点自身权限不变。
    expect(menuById[ids.dupChild]).toMatchObject({
      pid: ids.adminMenu,
      name: 'CustomDupChild',
      permission: 'custom:dup:child',
      status: true,
      is_show: true,
    })

    const roles = await queryRows<{ id: string; role_name: string }>(
      fixture,
      'SELECT id,role_name FROM sys_role WHERE id IN ($1,$2) ORDER BY id',
      [ids.adminRole, ids.appRole],
    )
    expect(roles).toEqual(
      [
        { id: ids.adminRole, role_name: 'custom-dup' },
        { id: ids.appRole, role_name: `custom-dup [legacy ${ids.appRole}]` },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    )

    // 重复权限的旧 junction 归并到 admin 保留行；自定义子节点引用不变。
    const roleMenus = await queryRows<{ menu_id: string }>(
      fixture,
      'SELECT menu_id FROM sys_role_menu WHERE role_id = $1 ORDER BY menu_id',
      [ids.appRole],
    )
    expect(roleMenus.map((row) => row.menu_id).sort()).toEqual(
      [ids.adminMenu, ids.customChild].sort(),
    )
    const childRoleMenus = await queryRows<{ menu_id: string }>(
      fixture,
      'SELECT menu_id FROM sys_role_menu WHERE role_id = $1 ORDER BY menu_id',
      [ids.childOnlyRole],
    )
    // 只拥有子节点的角色不继承 winner 的权限/菜单引用，子树改挂不扩大授权。
    expect(childRoleMenus.map((row) => row.menu_id)).toEqual([ids.dupChild])

    const policies = await queryRows<{
      client_type: string
      max_sessions: number | null
      share_token: boolean | null
      status: boolean
      require_mfa: boolean | null
      require_cap: boolean | null
      on_new_login: string | null
      require_mfa_setup: boolean | null
    }>(
      fixture,
      `SELECT client_type,max_sessions,share_token,status,require_mfa,require_cap,
              on_new_login,require_mfa_setup
         FROM auth_client_policy ORDER BY client_type`,
    )
    expect(policies).toEqual([
      {
        client_type: 'admin-desktop',
        max_sessions: 4,
        share_token: true,
        status: false,
        require_mfa: null,
        require_cap: false,
        on_new_login: null,
        require_mfa_setup: null,
      },
      {
        client_type: 'admin-web',
        max_sessions: 7,
        share_token: true,
        status: true,
        require_mfa: null,
        require_cap: null,
        on_new_login: null,
        require_mfa_setup: null,
      },
      {
        client_type: 'miniapp',
        max_sessions: null,
        share_token: null,
        status: true,
        require_mfa: null,
        require_cap: null,
        on_new_login: 'replace',
        require_mfa_setup: null,
      },
      {
        client_type: 'mobile-app',
        max_sessions: null,
        share_token: null,
        status: true,
        require_mfa: null,
        require_cap: null,
        on_new_login: null,
        require_mfa_setup: null,
      },
    ])
    const policyCount = await queryRows<{ n: number }>(
      fixture,
      'SELECT count(*)::int AS n FROM auth_client_policy',
    )
    expect(policyCount[0]?.n).toBe(4)

    // 当前 seed 不能复活/删除自定义行，也不撞唯一索引。
    seedCurrentRealmFixture(fixture.databaseName)
    const stillThere = await queryRows<{ id: string }>(
      fixture,
      'SELECT id FROM sys_menu WHERE id IN ($1,$2,$3,$4) ORDER BY id',
      [ids.adminMenu, ids.appMenu, ids.customChild, ids.dupChild],
    )
    expect(stillThere).toHaveLength(4)
  }, 120_000)
})

describe('legacy 自定义 admin 行与内置 seed 同名/同权限：内置行优先且当前 seed 可重放', () => {
  let fixture: LegacyRealmDatabase
  const ids = {
    selfMenu: randomUUID(),
    selfCatalog: randomUUID(),
    permissionMenu: randomUUID(),
    role: randomUUID(),
  }
  const builtinSelfMenu = '2748aa73-db6f-454e-a527-b0fd7d6f70dc'
  const builtinSelfCatalog = 'abf072c9-fe49-5c32-8e3c-b462a04f2027'
  const builtinAppUserRole = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'

  beforeAll(async () => {
    fixture = await createLegacyRealmDatabase('seedguard')
    seedLegacyRealmFixture(fixture.databaseName)
    const ds = createPgDataSource(fixture.pg, fixture.databaseName)
    await ds.initialize()
    try {
      // 自定义 admin 行创建时间更早，旧排序（admin 优先 / created_at）会让它抢占内置 app 行。
      await ds.query(
        `INSERT INTO sys_menu
           (id,pid,type,path,name,title,permission,realm,status,is_show,sort_order,created_at,updated_at)
         VALUES
           ($1, NULL, 'menu', 'custom-self-service', 'AppSelfService', 'Custom SelfService', NULL, 'admin', true, true, 1,
            '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z'),
           ($2, NULL, 'catalog', 'custom-app', 'menu:catalog:AppSelfService:app', 'Custom App', NULL, 'admin', true, true, 2,
            '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z'),
           ($3, NULL, 'menu', 'shadow-permission', 'ShadowPermissionMenu', 'Shadow Permission Menu',
            'system:user:list', 'admin', true, true, 3,
            '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z')`,
        [ids.selfMenu, ids.selfCatalog, ids.permissionMenu],
      )
      await ds.query(
        `INSERT INTO sys_role
           (id,role_name,realm,status,data_scope,description,created_at,updated_at)
         VALUES
           ($1, 'app-user', 'admin', true, 1, 'custom shadow role',
            '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z')`,
        [ids.role],
      )
    } finally {
      await ds.destroy()
    }
  })

  afterAll(async () => {
    if (fixture !== undefined) await dropLegacyRealmDatabase(fixture)
  })

  it('内置菜单/角色/权限保留，自定义行改名或清权限保留，当前 seed 重放不撞唯一键', async () => {
    const seedMenus = readCurrentSeedJson<CurrentSeedMenuRow[]>('sys_menu.json')
    const seedPermissionMenu = seedMenus.find((row) => row.permission === 'system:user:list')
    expect(seedPermissionMenu, '当前 seed 缺少 system:user:list 内置行').toBeDefined()
    if (seedPermissionMenu === undefined) return

    await withMigrationsDataSource(fixture, async (ds) => {
      const applied = await ds.runMigrations({ transaction: 'each' })
      expect(applied.map((migration) => migration.name)).toEqual([
        'UnifyAccountAuthorization2026122700000',
        'ConvergeLegacyRealm2026122800000',
      ])
    })

    const menuIds = [
      builtinSelfMenu,
      builtinSelfCatalog,
      seedPermissionMenu.id,
      ids.selfMenu,
      ids.selfCatalog,
      ids.permissionMenu,
    ]
    const readMenus = async () =>
      queryRows<{
        id: string
        name: string | null
        permission: string | null
        status: boolean
        is_show: boolean
      }>(
        fixture,
        `SELECT id,name,permission,status,is_show FROM sys_menu
          WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [menuIds],
      )
    const readRoles = async () =>
      queryRows<{ id: string; role_name: string }>(
        fixture,
        `SELECT id,role_name FROM sys_role WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[builtinAppUserRole, ids.role]],
      )

    const assertConverged = async () => {
      const menusById = Object.fromEntries((await readMenus()).map((row) => [row.id, row]))
      expect(menusById[builtinSelfMenu]).toMatchObject({ name: 'AppSelfService' })
      expect(menusById[ids.selfMenu]).toMatchObject({
        name: `AppSelfService [legacy ${ids.selfMenu}]`,
      })
      expect(menusById[builtinSelfCatalog]).toMatchObject({
        name: 'menu:catalog:AppSelfService:app',
      })
      expect(menusById[ids.selfCatalog]).toMatchObject({
        name: `menu:catalog:AppSelfService:app [legacy ${ids.selfCatalog}]`,
      })
      expect(menusById[seedPermissionMenu.id]).toMatchObject({
        permission: 'system:user:list',
        status: true,
      })
      expect(menusById[ids.permissionMenu]).toMatchObject({
        name: 'ShadowPermissionMenu',
        permission: null,
        status: false,
        is_show: false,
      })

      const rolesById = Object.fromEntries((await readRoles()).map((row) => [row.id, row]))
      expect(rolesById[builtinAppUserRole]).toMatchObject({ role_name: 'app-user' })
      expect(rolesById[ids.role]).toMatchObject({
        role_name: `app-user [legacy ${ids.role}]`,
      })
    }

    await assertConverged()

    // 真正重放当前 seed：若内置名/权限被自定义 admin 行抢占，这里会撞 uq_menu_name/role_name/permission。
    seedCurrentRealmFixture(fixture.databaseName)
    await assertConverged()
  }, 120_000)
})

describe('不完整 legacy realm schema：明确报错，不静默误判或落半套 DDL', () => {
  let fixture: LegacyRealmDatabase

  beforeAll(async () => {
    fixture = await createLegacyRealmDatabase('incomplete')
    const ds = createPgDataSource(fixture.pg, fixture.databaseName)
    await ds.initialize()
    try {
      await ds.query('ALTER TABLE sys_log_auth DROP COLUMN realm CASCADE')
    } finally {
      await ds.destroy()
    }
  })

  afterAll(async () => {
    if (fixture !== undefined) await dropLegacyRealmDatabase(fixture)
  })

  it('#37 与 #38 均拒绝，错误列出缺失表且不留下角色新列/索引', async () => {
    const ds = createPgDataSource(fixture.pg, fixture.databaseName)
    await ds.initialize()
    try {
      const qr = ds.createQueryRunner()
      await qr.connect()
      try {
        await expect(new UnifyAccountAuthorization2026122700000().up(qr)).rejects.toThrow(
          /incomplete legacy realm schema:.*missing on \[sys_log_auth\]/,
        )
        await expect(new ConvergeLegacyRealm2026122800000().up(qr)).rejects.toThrow(
          /incomplete legacy realm schema:.*missing on \[sys_log_auth\]/,
        )
      } finally {
        await qr.release()
      }
      const flags = await ds.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'sys_role'
            AND column_name IN ('is_super','is_read_only','require_mfa','is_protected')`,
      )
      expect(flags).toEqual([])
      const indexes = await ds.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN ('uq_role_name','uq_menu_name','uq_menu_permission','uq_client_policy_client_type')`,
      )
      expect(indexes).toEqual([])
    } finally {
      await ds.destroy()
    }
  }, 120_000)
})
