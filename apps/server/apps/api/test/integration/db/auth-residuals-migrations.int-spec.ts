import type { QueryRunner } from 'typeorm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { DataSource } from 'typeorm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { MultiClientKernel1793440000000 } from '../../../migrations/1793440000000-MultiClientKernel'
import { AuthSchemaDedup1793460000000 } from '../../../migrations/1793460000000-AuthSchemaDedup'
import { AuthDataCanon1793470000000 } from '../../../migrations/1793470000000-AuthDataCanon'
import { AdminMobileClientType1793520000000 } from '../../../migrations/1793520000000-AdminMobileClientType'
import { AuthClientPolicyRealm1793550000000 } from '../../../migrations/1793550000000-AuthClientPolicyRealm'

/**
 * 迁移在**本轮集成库**上的可重放 / 收敛性（不碰 dev 库；库名由 integration globalSetup 生成）。
 *
 * 覆盖三条确认问题：
 * 1. `179344` 的 `INSERT ... ON CONFLICT (realm, client_type)` 在 `179346` 删掉 realm 列后
 *    重放会报 `column "realm" does not exist` —— 重放必须幂等跳过；
 * 2. `179346` 建 `client_type` 唯一索引前必须先去重（旧库可能同时有 admin/app 两条同端策略）；
 * 3. `179347` 的数据归一（app_setting 类型 / newUserSignup、策略种子 TTL、缺行回填、
 *    `uq_menu_name` → `(realm, name)`）必须幂等。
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

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows: Array<{ c: number }> = await pg.query(
    `SELECT count(*)::int AS c
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column],
  )
  return (rows[0]?.c ?? 0) > 0
}

async function indexDef(name: string): Promise<string | null> {
  const rows: Array<{ indexdef: string }> = await pg.query(
    'SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
    ['public', name],
  )
  return rows[0]?.indexdef ?? null
}

/** 把策略表恢复成「无 realm 列 + client_type 单列唯一」的基线（失败路径也能清理） */
async function normalizePolicyTable(): Promise<void> {
  if (await columnExists('auth_client_policy', 'realm')) {
    await pg.query(`
      DELETE FROM auth_client_policy p
      USING (
        SELECT id, row_number() OVER (
          PARTITION BY client_type
          ORDER BY COALESCE(
            realm = CASE WHEN client_type IN ('miniapp', 'mobile-app') THEN 'app' ELSE 'admin' END,
            false
          ) DESC, id
        ) AS rn
          FROM auth_client_policy
      ) ranked
      WHERE p.id = ranked.id AND ranked.rn > 1`)
    await pg.query('ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS realm')
  }
  await pg.query(
    'CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_client_type ON auth_client_policy (client_type)',
  )
}

/** 本 spec 会把策略表退回 pre-K7b 形态；afterEach 必须恢复到 K7b 基线，避免污染共享库 */
async function restorePolicyRealmSchema(): Promise<void> {
  await normalizePolicyTable()
  await new AuthClientPolicyRealm1793550000000().up(pg)
}

beforeAll(async () => {
  await dataSource.initialize()
  pg = dataSource.createQueryRunner()
})

afterEach(async () => {
  await pg.query("DELETE FROM app_setting WHERE setting_key = 'app.auth.email'")
  await restorePolicyRealmSchema()
})

afterAll(async () => {
  await pg.release()
  await dataSource.destroy()
})

describe('179344 重放（179346 已删 realm 列）', () => {
  it('全量迁移后重跑 179344 不报 column "realm" does not exist', async () => {
    // 现状：179344 的 INSERT 仍引用 realm 列，重放到 179346 之后的库会直接炸。
    // 修复后应通过「列存在才播种」的幂等块静默跳过。
    await expect(new MultiClientKernel1793440000000().up(pg)).resolves.toBeUndefined()
    expect(await columnExists('auth_client_policy', 'client_type')).toBe(true)
  })
})

describe('179346 去重（建 client_type 唯一索引前）', () => {
  it('旧库 admin/app 同端策略并存 → 按 contract 映射保留 canonical 行', async () => {
    await normalizePolicyTable()

    const canonicalRows: Array<{ id: string; max_sessions: number }> = await pg.query(
      `SELECT id, max_sessions FROM auth_client_policy WHERE client_type = 'miniapp'`,
    )
    const canonical = canonicalRows[0]
    if (canonical === undefined) throw new Error('内置策略缺 miniapp 行')

    // 还原 179344 时代的形态：realm 列在、复合唯一约束已被 179346 删除
    await pg.query('ALTER TABLE auth_client_policy ADD COLUMN realm varchar(16)')
    await pg.query(`
      UPDATE auth_client_policy
         SET realm = CASE WHEN client_type IN ('miniapp', 'mobile-app') THEN 'app' ELSE 'admin' END`)
    await pg.query('DROP INDEX IF EXISTS uq_client_policy_client_type')
    await pg.query(
      `INSERT INTO auth_client_policy (realm, client_type, max_sessions)
       VALUES ('admin', 'miniapp', $1)`,
      [canonical.max_sessions + 10],
    )

    await expect(new AuthSchemaDedup1793460000000().up(pg)).resolves.toBeUndefined()

    expect(await columnExists('auth_client_policy', 'realm')).toBe(false)
    expect(await indexDef('uq_client_policy_client_type')).not.toBeNull()

    const remaining: Array<{ id: string; max_sessions: number }> = await pg.query(
      `SELECT id, max_sessions FROM auth_client_policy WHERE client_type = 'miniapp'`,
    )
    expect(remaining).toHaveLength(1)
    // canonical（realm='app'）那行的值被保留，admin 重复行被丢
    expect(remaining[0]?.id).toBe(canonical.id)
    expect(remaining[0]?.max_sessions).toBe(canonical.max_sessions)
  })

  it('重复重放 179346 幂等（唯一索引已存在 / 列已删）', async () => {
    await expect(new AuthSchemaDedup1793460000000().up(pg)).resolves.toBeUndefined()
    await expect(new AuthSchemaDedup1793460000000().up(pg)).resolves.toBeUndefined()
  })
})

describe('179347 数据归一', () => {
  it('app_setting 旧字符串归一为 number，newUserSignup 强制 0', async () => {
    await pg.query(
      `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
       VALUES ('邮箱验证码', 'app.auth.email', $1, 'auth')
       ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
      [
        JSON.stringify({
          authEnable: '1',
          verifyFigure: '6',
          verifyTtl: '300',
          sendEnable: '1',
          sendLimit: '5',
          sendTtl: '600',
          newUserSignup: '1',
        }),
      ],
    )

    // 179347 的策略种子 SQL 以 client_type 单列唯一为前提；K7b 后必须先退回该形态再重放。
    await normalizePolicyTable()

    const migration = new AuthDataCanon1793470000000()
    await migration.up(pg)
    await migration.up(pg) // 幂等

    const rows: Array<{ setting_value: string }> = await pg.query(
      "SELECT setting_value FROM app_setting WHERE setting_key = 'app.auth.email'",
    )
    const value = JSON.parse(rows[0]?.setting_value ?? '{}') as Record<string, unknown>

    expect(value).toEqual({
      authEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendEnable: 1,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
    })
  })

  it('策略种子 TTL 归一为 NULL（env 兜底生效）+ 缺行回填 + require_cap 继承（R2 后为 NULL）', async () => {
    await normalizePolicyTable()
    await pg.query(`
      UPDATE auth_client_policy
         SET absolute_ttl_seconds = 604800, updated_at = created_at
       WHERE client_type = 'admin-web'`)
    await pg.query("DELETE FROM auth_client_policy WHERE client_type = 'mobile-app'")

    const migration = new AuthDataCanon1793470000000()
    await migration.up(pg)

    const rows: Array<{
      client_type: string
      absolute_ttl_seconds: number | null
      require_cap: boolean | null
    }> = await pg.query(
      `SELECT client_type, absolute_ttl_seconds, require_cap
         FROM auth_client_policy
        ORDER BY client_type`,
    )

    expect(rows.map((row) => row.client_type)).toEqual([
      'admin-desktop',
      'admin-mobile',
      'admin-web',
      'miniapp',
      'mobile-app',
    ])
    for (const row of rows) {
      expect(row.absolute_ttl_seconds, `${row.client_type}.absolute_ttl_seconds`).toBeNull()
    }
    // 179350 把内置行的 require_cap 归一为 NULL；本用例在其后重放 179347：
    // 已存在的 admin-desktop 行保留 NULL；被删的 mobile-app 以列默认 false 回填
    // （全新库随后由 179350 归一为 NULL）。
    expect(rows.find((row) => row.client_type === 'admin-desktop')?.require_cap).toBeNull()
    expect(rows.find((row) => row.client_type === 'mobile-app')?.require_cap).toBe(false)
  })

  it('sys_menu 唯一键改为 (realm, name)（admin/app 同名菜单可并存）', async () => {
    const index = await indexDef('uq_menu_realm_name')
    expect(index, 'uq_menu_realm_name 不存在').not.toBeNull()
    expect(index ?? '').toContain('(realm, name)')
    expect(await indexDef('uq_menu_name'), '旧的全局 uq_menu_name 必须删除').toBeNull()
  })
})

describe('179352 回退护栏：down 不静默删数据', () => {
  /** 在事务里制造「不可回退」状态，跑 down 断言失败，再回滚（不污染共享库） */
  async function expectDownRejected(
    prepare: (runner: QueryRunner) => Promise<void>,
    message: RegExp,
  ): Promise<void> {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await prepare(runner)
      await expect(new AdminMobileClientType1793520000000().down(runner)).rejects.toThrow(message)
    } finally {
      if (runner.isTransactionActive) {
        await runner.rollbackTransaction()
      }
      await runner.release()
    }
  }

  it('仍有 admin-mobile 审计行 → 明确失败', async () => {
    await expectDownRejected(async (runner) => {
      await runner.query(
        `INSERT INTO sys_log_auth (type, client_type) VALUES ('opaque', 'admin-mobile')`,
      )
    }, /admin-mobile 审计行/)
  })

  it('策略种子行被改成显式配置 → 明确失败', async () => {
    await expectDownRejected(async (runner) => {
      // 共享库可能已有其它 spec 留下的 admin-mobile 审计/RT 行；down 先查它们再查
      // policy，不清理就到不了本用例的目标分支。同事务清理且回滚会恢复，不污染共享库。
      await runner.query(`DELETE FROM sys_log_auth WHERE client_type = 'admin-mobile'`)
      await runner.query(`DELETE FROM auth_refresh_token WHERE client_type = 'admin-mobile'`)
      await runner.query(
        `UPDATE auth_client_policy SET max_sessions = 7 WHERE client_type = 'admin-mobile'`,
      )
    }, /已改为显式配置/)
  })
})

describe('179355 K7b 策略表 realm 化', () => {
  it('UP 幂等：K7b 库上重复执行不报错，行矩阵不漂移', async () => {
    const migration = new AuthClientPolicyRealm1793550000000()
    await expect(migration.up(pg)).resolves.toBeUndefined()
    await expect(migration.up(pg)).resolves.toBeUndefined()

    const rows: Array<{ realm: string; client_type: string; status: boolean }> = await pg.query(
      `SELECT realm, client_type, status FROM auth_client_policy
        WHERE (realm, client_type) IN (('admin', 'miniapp'), ('admin', 'mobile-app'))`,
    )
    expect(
      rows.map((row) => `${row.realm}:${row.client_type}:${String(row.status)}`).sort(),
    ).toEqual(['admin:miniapp:false', 'admin:mobile-app:false'])
  })

  it('pre-K7b 形态（无 realm 列）→ 回填 legacy realm + 追加 admin native 占位行', async () => {
    await normalizePolicyTable()
    expect(await columnExists('auth_client_policy', 'realm')).toBe(false)

    await new AuthClientPolicyRealm1793550000000().up(pg)

    const rows: Array<{ realm: string; client_type: string; status: boolean }> = await pg.query(
      `SELECT realm, client_type, status FROM auth_client_policy ORDER BY realm, client_type`,
    )
    const byKey = new Map(rows.map((row) => [`${row.realm}:${row.client_type}`, row.status]))

    expect(byKey.get('admin:admin-web')).toBe(true)
    expect(byKey.get('admin:admin-desktop')).toBe(true)
    expect(byKey.get('admin:admin-mobile')).toBe(true)
    expect(byKey.get('app:miniapp')).toBe(true)
    expect(byKey.get('app:mobile-app')).toBe(true)
    // K7b 新增占位行：停用，K7c 才启用
    expect(byKey.get('admin:miniapp')).toBe(false)
    expect(byKey.get('admin:mobile-app')).toBe(false)

    const index = await indexDef('uq_client_policy_realm_client_type')
    expect(index ?? '').toContain('(realm, client_type)')
  })

  it('DOWN：占位行被改成显式配置 → 响亮失败（不静默丢配置）', async () => {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await runner.query(
        `UPDATE auth_client_policy SET max_sessions = 7
          WHERE realm = 'admin' AND client_type = 'miniapp'`,
      )
      await expect(new AuthClientPolicyRealm1793550000000().down(runner)).rejects.toThrow(
        /已被修改或启用/,
      )
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })

  it('DOWN：删除占位行、恢复 client_type 单列唯一并删除 realm 列（事务内验证后回滚）', async () => {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await new AuthClientPolicyRealm1793550000000().down(runner)

      const columns: Array<{ column_name: string }> = await runner.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_client_policy'
            AND column_name = 'realm'`,
      )
      expect(columns).toEqual([])

      const indexes: Array<{ indexname: string; indexdef: string }> = await runner.query(
        'SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1',
        ['auth_client_policy'],
      )
      expect(indexes.map((index) => index.indexname)).toContain('uq_client_policy_client_type')
      expect(indexes.map((index) => index.indexname)).not.toContain(
        'uq_client_policy_realm_client_type',
      )

      await new AuthClientPolicyRealm1793550000000().up(runner)
      const reAdded: Array<{ c: number }> = await runner.query(
        `SELECT count(*)::int AS c FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_client_policy'
            AND column_name = 'realm'`,
      )
      expect(reAdded[0]?.c).toBe(1)
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })
})
