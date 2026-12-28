import type { QueryRunner } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { UnifyAccountAuthorization2026122700000 } from '../../../migrations/20261227-UnifyAccountAuthorization'
import { MultiClientKernel1793440000000 } from '../../../migrations/1793440000000-MultiClientKernel'
import { AuthSchemaDedup1793460000000 } from '../../../migrations/1793460000000-AuthSchemaDedup'
import { AuthDataCanon1793470000000 } from '../../../migrations/1793470000000-AuthDataCanon'
import { DropAdminMobileClient1793560000000 } from '../../../migrations/1793560000000-DropAdminMobileClient'
import { EnableStandardCapForDesktopMobile1793590000000 } from '../../../migrations/1793590000000-EnableStandardCapForDesktopMobile'
import { EnableMiniappWasmCapOpaque1793600000000 } from '../../../migrations/1793600000000-EnableMiniappWasmCapOpaque'

/**
 * 迁移链最终形态契约（真实集成库；globalSetup 每轮新库从零跑全链）：
 * 1. 六张核心表列集 / CHECK 集 / 索引集与最终结构精确一致（白名单断言，不写旧词字面）；
 * 2. sys_role 安全属性列与默认值、四个全局唯一索引（role_name / name / permission / client_type）；
 * 3. 统一账号授权迁移 up/down 幂等可逆；重写后的历史迁移在最终库上重放幂等、不改策略矩阵。
 * 全链 up → undo 全部 → 重新 up 的可逆性由 globalSetup 覆盖；这里锁住最终态与重放。
 */

function envValue(key: string): string {
  const envPath = resolve(process.cwd(), 'env-local', '.env.development')
  const text = readFileSync(envPath, 'utf8')
  const line = text.split(/\r?\n/).find((item) => item.startsWith(`${key}=`))
  if (line === undefined) throw new Error(`[migrations-int-spec] ${envPath} 缺少 ${key}`)
  return line.slice(key.length + 1).trim()
}

const database = process.env.DATABASE_PG_NAME ?? ''
if (!database.startsWith('walnut_admin_it_')) {
  throw new Error(`[migrations-int-spec] 拒绝连接非本轮集成库：${database}`)
}

const dataSource = new DataSource({
  type: 'postgres',
  host: envValue('DATABASE_PG_HOST'),
  port: Number.parseInt(envValue('DATABASE_PG_PORT'), 10),
  username: envValue('DATABASE_PG_USER'),
  password: envValue('DATABASE_PG_PASS'),
  database,
  // 迁移只跑结构 SQL：本 spec 不注册实体、不 synchronize
  entities: [],
  synchronize: false,
  migrations: [],
  logging: ['error'],
})

let pg: QueryRunner

async function withTransaction<T>(fn: () => Promise<T>): Promise<T> {
  await pg.startTransaction()
  try {
    return await fn()
  } finally {
    if (pg.isTransactionActive) await pg.rollbackTransaction()
  }
}

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pg.query(sql, params)) as T[]
}

async function columnNames(table: string): Promise<string[]> {
  const rows = await queryRows<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY column_name`,
    [table],
  )
  return rows.map((row) => row.column_name)
}

async function checkConstraintNames(table: string): Promise<string[]> {
  const rows = await queryRows<{ conname: string }>(
    `SELECT conname
       FROM pg_constraint
      WHERE conrelid = $1::regclass AND contype = 'c'
      ORDER BY conname`,
    [table],
  )
  return rows.map((row) => row.conname)
}

async function indexNames(table: string): Promise<string[]> {
  const rows = await queryRows<{ indexname: string }>(
    `SELECT indexname
       FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = $1
      ORDER BY indexname`,
    [table],
  )
  return rows.map((row) => row.indexname)
}

async function indexDef(name: string): Promise<string | null> {
  const rows = await queryRows<{ indexdef: string }>(
    'SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
    ['public', name],
  )
  return rows[0]?.indexdef ?? null
}

let savepointCounter = 0

/** 在事务内断言写入被约束拒绝（PG 会中止事务，用 SAVEPOINT 恢复继续断言） */
async function expectQueryRejectsCode(sql: string, params: unknown[], code: string): Promise<void> {
  savepointCounter += 1
  const savepoint = `sp_migrations_${savepointCounter}`
  await pg.query(`SAVEPOINT ${savepoint}`)
  let caught: unknown = null
  try {
    await pg.query(sql, params)
  } catch (error) {
    caught = error
  }
  await pg.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
  await pg.query(`RELEASE SAVEPOINT ${savepoint}`)
  if (caught === null) throw new Error(`expected query to fail with ${code}: ${sql}`)
  expect(caught).toMatchObject({ code })
}

async function policyMatrix(): Promise<Array<Record<string, unknown>>> {
  return queryRows<Record<string, unknown>>(
    `SELECT client_type, allow_concurrent, share_token, max_sessions, on_new_login,
            replace_scope, absolute_ttl_seconds, require_device, require_sign, require_cap,
            require_mfa, allowed_login_channels, require_mfa_setup, status
       FROM auth_client_policy
      ORDER BY client_type`,
  )
}

/** 六张核心表的最终列集（白名单；任何多出的旧账号维度列都会让断言失败） */
const FINAL_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sys_user: [
    'age',
    'avatar',
    'created_at',
    'current_role_id',
    'dept_id',
    'description',
    'gender',
    'id',
    'mfa_setup',
    'nick_name',
    'role_mode',
    'status',
    'updated_at',
    'user_name',
  ],
  sys_role: [
    'created_at',
    'data_scope',
    'description',
    'id',
    'is_protected',
    'is_read_only',
    'is_super',
    'require_mfa',
    'role_name',
    'sort_order',
    'status',
    'updated_at',
  ],
  sys_menu: [
    'active_icon',
    'affix',
    'badge',
    'cache',
    'cache_key_strategy',
    'component',
    'created_at',
    'hijack_refresh',
    'icon',
    'id',
    'is_show',
    'leave_tip',
    'mask_url',
    'menu_active_name',
    'menu_active_same_tab',
    'name',
    'path',
    'permission',
    'pid',
    'position',
    'sort_order',
    'status',
    'ternal',
    'title',
    'transition',
    'type',
    'updated_at',
    'url',
    'watermark',
  ],
  sys_log_auth: [
    'authenticated_at',
    'browser',
    'client_type',
    'device_id',
    'id',
    'identifier',
    'ip',
    'location',
    'msg',
    'os',
    'success',
    'type',
    'user_id',
    'user_name',
  ],
  auth_refresh_token: [
    'absolute_expires_at',
    'client_type',
    'created_at',
    'device_id',
    'encrypted_token',
    'expired_at',
    'id',
    'jti',
    'legacy_session_cleanup_pending',
    'revoke_reason',
    'revoked',
    'session_id',
    'user_id',
  ],
  auth_client_policy: [
    'absolute_ttl_seconds',
    'allow_concurrent',
    'allowed_login_channels',
    'client_type',
    'created_at',
    'id',
    'max_sessions',
    'on_new_login',
    'replace_scope',
    'require_cap',
    'require_device',
    'require_mfa',
    'require_mfa_setup',
    'require_sign',
    'share_token',
    'status',
    'updated_at',
    'version',
  ],
}

/** 六张核心表的最终 CHECK 集（旧账号维度 CHECK 不在白名单 → 精确相等即证明已不存在） */
const FINAL_CHECKS: Readonly<Record<string, readonly string[]>> = {
  sys_user: ['ck_user_age', 'ck_user_gender', 'ck_user_role_mode'],
  sys_role: ['ck_role_data_scope'],
  sys_menu: ['ck_menu_cache_key_strategy', 'ck_menu_ternal', 'ck_menu_type'],
  sys_log_auth: ['ck_log_auth_client_type', 'ck_log_auth_type'],
  auth_refresh_token: ['ck_refresh_token_revoke_reason', 'ck_rt_client_type'],
  auth_client_policy: [
    'ck_client_policy_absolute_ttl_positive',
    'ck_client_policy_allowed_login_channels_array',
    'ck_client_policy_client_type',
    'ck_client_policy_max_sessions',
    'ck_client_policy_max_sessions_positive',
    'ck_client_policy_on_new_login',
    'ck_client_policy_replace_scope',
    'ck_client_policy_version_positive',
  ],
}

/** 六张核心表的最终索引集（旧账号维度索引不在白名单 → 精确相等即证明已不存在） */
const FINAL_INDEXES: Readonly<Record<string, readonly string[]>> = {
  sys_user: [
    'idx_user_created_at',
    'idx_user_current_role',
    'idx_user_dept',
    'pk_sys_user',
    'uq_user_name',
  ],
  sys_role: ['idx_role_created_at', 'pk_sys_role', 'uq_role_name'],
  sys_menu: [
    'idx_menu_pid',
    'idx_menu_status_sort_order',
    'pk_sys_menu',
    'uq_menu_name',
    'uq_menu_permission',
  ],
  sys_log_auth: ['idx_log_auth_at', 'idx_log_auth_device', 'idx_log_auth_user', 'pk_sys_log_auth'],
  auth_refresh_token: [
    'idx_rt_active_expired',
    'idx_rt_device',
    'idx_rt_expired',
    'idx_rt_legacy_cleanup_pending',
    'idx_rt_user',
    'pk_auth_refresh_token',
    'uq_jti',
    'uq_rt_active_device_user',
  ],
  // 表由 `id uuid PRIMARY KEY` 建立，未显式命名主键约束 → PostgreSQL 默认 `<table>_pkey`。
  auth_client_policy: ['auth_client_policy_pkey', 'uq_client_policy_client_type'],
}

const FINAL_POLICY_MATRIX: ReadonlyArray<Record<string, unknown>> = [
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
    allowed_login_channels: null,
    require_mfa_setup: null,
    status: true,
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
    allowed_login_channels: null,
    require_mfa_setup: null,
    status: true,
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
    allowed_login_channels: null,
    require_mfa_setup: null,
    status: true,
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
    allowed_login_channels: null,
    require_mfa_setup: null,
    status: true,
  },
]

beforeAll(async () => {
  await dataSource.initialize()
  pg = dataSource.createQueryRunner()
  await pg.connect()
})

afterAll(async () => {
  await pg?.release()
  await dataSource.destroy()
})

describe('最终全局模型 schema 契约（新库全链迁移后）', () => {
  it('六表列集精确等于最终列集（旧账号维度列不存在）', async () => {
    for (const [table, expected] of Object.entries(FINAL_COLUMNS)) {
      expect(await columnNames(table), table).toEqual([...expected].sort())
    }
  })

  it('六表 CHECK 集精确等于最终 CHECK 集（旧账号维度 CHECK 不存在）', async () => {
    for (const [table, expected] of Object.entries(FINAL_CHECKS)) {
      expect(await checkConstraintNames(table), table).toEqual([...expected].sort())
    }
  })

  it('六表索引集精确等于最终索引集（旧账号维度索引不存在）', async () => {
    for (const [table, expected] of Object.entries(FINAL_INDEXES)) {
      expect(await indexNames(table), table).toEqual([...expected].sort())
    }
  })

  it('四个全局唯一索引存在且 shape 正确：role_name / menu name / menu permission / client_type', async () => {
    const roleName = await indexDef('uq_role_name')
    expect(roleName, 'uq_role_name 不存在').not.toBeNull()
    expect(roleName ?? '').toMatch(
      /CREATE UNIQUE INDEX uq_role_name ON public\.sys_role USING btree \(role_name\)/,
    )

    const menuName = await indexDef('uq_menu_name')
    expect(menuName, 'uq_menu_name 不存在').not.toBeNull()
    expect(menuName ?? '').toMatch(
      /CREATE UNIQUE INDEX uq_menu_name ON public\.sys_menu USING btree \(name\) WHERE \(name IS NOT NULL\)/,
    )

    const menuPermission = await indexDef('uq_menu_permission')
    expect(menuPermission, 'uq_menu_permission 不存在').not.toBeNull()
    expect(menuPermission ?? '').toMatch(
      /CREATE UNIQUE INDEX uq_menu_permission ON public\.sys_menu USING btree \(permission\) WHERE \(permission IS NOT NULL\)/,
    )

    const clientType = await indexDef('uq_client_policy_client_type')
    expect(clientType, 'uq_client_policy_client_type 不存在').not.toBeNull()
    expect(clientType ?? '').toMatch(
      /CREATE UNIQUE INDEX uq_client_policy_client_type ON public\.auth_client_policy USING btree \(client_type\)/,
    )
  })

  it('sys_role 安全属性列：boolean NOT NULL，require_mfa 默认 true，其余默认 false', async () => {
    const columns = await queryRows<{
      column_name: string
      data_type: string
      is_nullable: string
      column_default: string | null
    }>(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sys_role'
          AND column_name = ANY($1::text[])
        ORDER BY column_name`,
      [['is_protected', 'is_read_only', 'is_super', 'require_mfa']],
    )
    expect(columns).toEqual([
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
  })

  it('最终策略矩阵：恰好四端 client_type 行；TTL 全 NULL；miniapp 仅 on_new_login=replace', async () => {
    expect(await policyMatrix()).toEqual(FINAL_POLICY_MATRIX)
  })
})

describe('20261227 统一账号授权 DDL 迁移（真实 PG，事务回滚）', () => {
  it('up 幂等；down 只回收本迁移新增列与 uq_menu_permission；再 up 恢复', async () => {
    const migration = new UnifyAccountAuthorization2026122700000()
    await withTransaction(async () => {
      // 最终库上重复 up 幂等
      await expect(migration.up(pg)).resolves.toBeUndefined()
      await expect(migration.up(pg)).resolves.toBeUndefined()
      expect(await columnNames('sys_role')).toEqual(
        expect.arrayContaining(['is_super', 'is_read_only', 'require_mfa', 'is_protected']),
      )
      expect(await indexDef('uq_menu_permission')).not.toBeNull()

      await expect(migration.down(pg)).resolves.toBeUndefined()
      const afterDown = await columnNames('sys_role')
      for (const flag of ['is_super', 'is_read_only', 'require_mfa', 'is_protected']) {
        expect(afterDown, flag).not.toContain(flag)
      }
      expect(await indexDef('uq_menu_permission')).toBeNull()
      // 前三个全局唯一索引由更早的迁移拥有，回滚本迁移时保持不动
      expect(await indexDef('uq_role_name')).not.toBeNull()
      expect(await indexDef('uq_menu_name')).not.toBeNull()
      expect(await indexDef('uq_client_policy_client_type')).not.toBeNull()

      // down 幂等 → up 恢复
      await expect(migration.down(pg)).resolves.toBeUndefined()
      await expect(migration.up(pg)).resolves.toBeUndefined()
      expect(await columnNames('sys_role')).toEqual(expect.arrayContaining(['require_mfa']))
    })
  })

  it('新角色按默认值落库：require_mfa=true，is_super / is_read_only / is_protected=false', async () => {
    await withTransaction(async () => {
      const id = randomUUID()
      await pg.query(`INSERT INTO sys_role (id, role_name) VALUES ($1, $2)`, [
        id,
        `flags-default-${id.slice(0, 8)}`,
      ])
      const rows = await queryRows<{
        is_super: boolean
        is_read_only: boolean
        require_mfa: boolean
        is_protected: boolean
      }>(
        `SELECT is_super, is_read_only, require_mfa, is_protected
           FROM sys_role WHERE id = $1`,
        [id],
      )
      expect(rows).toEqual([
        { is_super: false, is_read_only: false, require_mfa: true, is_protected: false },
      ])
    })
  })

  it('全局唯一约束强制：role_name / menu name / menu permission / client_type', async () => {
    await withTransaction(async () => {
      const roleName = `uq-role-probe-${randomUUID().slice(0, 8)}`
      await pg.query(`INSERT INTO sys_role (role_name) VALUES ($1)`, [roleName])
      await expectQueryRejectsCode(
        `INSERT INTO sys_role (role_name) VALUES ($1)`,
        [roleName],
        '23505',
      )

      const menuName = `uq-menu-probe-${randomUUID().slice(0, 8)}`
      await pg.query(`INSERT INTO sys_menu (name) VALUES ($1)`, [menuName])
      await expectQueryRejectsCode(`INSERT INTO sys_menu (name) VALUES ($1)`, [menuName], '23505')

      const permission = `uq:permission:${randomUUID().slice(0, 8)}`
      await pg.query(`INSERT INTO sys_menu (permission) VALUES ($1)`, [permission])
      await expectQueryRejectsCode(
        `INSERT INTO sys_menu (permission) VALUES ($1)`,
        [permission],
        '23505',
      )

      // 菜单名 / 权限码为 NULL 时不受部分唯一索引限制（可多行 NULL）
      await pg.query(`INSERT INTO sys_menu (name, permission) VALUES (NULL, NULL)`)
      await pg.query(`INSERT INTO sys_menu (name, permission) VALUES (NULL, NULL)`)

      await expectQueryRejectsCode(
        `INSERT INTO auth_client_policy (client_type) VALUES ('admin-web')`,
        [],
        '23505',
      )
    })
  })
})

describe('重写后的历史迁移在最终库上重放幂等（事务回滚）', () => {
  it('179344 / 179346 / 179347 / 179356 / 179359 / 179360 重放不报错且不改最终策略矩阵', async () => {
    await withTransaction(async () => {
      const before = await policyMatrix()

      await expect(new MultiClientKernel1793440000000().up(pg)).resolves.toBeUndefined()
      await expect(new AuthSchemaDedup1793460000000().up(pg)).resolves.toBeUndefined()
      await expect(new AuthDataCanon1793470000000().up(pg)).resolves.toBeUndefined()
      await expect(new DropAdminMobileClient1793560000000().up(pg)).resolves.toBeUndefined()
      await expect(
        new EnableStandardCapForDesktopMobile1793590000000().up(pg),
      ).resolves.toBeUndefined()
      await expect(new EnableMiniappWasmCapOpaque1793600000000().up(pg)).resolves.toBeUndefined()

      expect(await policyMatrix()).toEqual(before)
      expect(await policyMatrix()).toEqual(FINAL_POLICY_MATRIX)
    })
  })
})
