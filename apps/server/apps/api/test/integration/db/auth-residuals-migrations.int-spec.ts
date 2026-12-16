import type { QueryRunner } from 'typeorm'
import { createHash } from 'node:crypto'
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
import { DropAdminMobileClient1793560000000 } from '../../../migrations/1793560000000-DropAdminMobileClient'
import { AuthClientPolicyChannels1793570000000 } from '../../../migrations/1793570000000-AuthClientPolicyChannels'
import { EnableAppWebDesktopClients1793580000000 } from '../../../migrations/1793580000000-EnableAppWebDesktopClients'
import { EnableStandardCapForDesktopMobile1793590000000 } from '../../../migrations/1793590000000-EnableStandardCapForDesktopMobile'
import { EnableMiniappWasmCapOpaque1793600000000 } from '../../../migrations/1793600000000-EnableMiniappWasmCapOpaque'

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

const CLIENT_TYPE_CHECK_FOUR = `client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`
const CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE = `client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')`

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
  // K7c 基线：admin-mobile 策略行不再存在（历史迁移可能重放过 179352）
  await pg.query("DELETE FROM auth_client_policy WHERE client_type = 'admin-mobile'")
  // pre-K7b 形态要能构造历史 admin-mobile 行：临时换回历史五端 CHECK。
  // 产品约束不放宽 —— afterEach 的 restore 会经 179356 重新收窄到四端。
  await pg.query(
    'ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type',
  )
  await pg.query(
    `ALTER TABLE auth_client_policy
       ADD CONSTRAINT ck_client_policy_client_type
       CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,
  )
}

/**
 * 本 spec 会把策略表退回 pre-K7b 形态；afterEach 恢复到当前基线（共享库）。
 * schema/行恢复不清配置列，因此还原子八行：配置列全 NULL + status=true，
 * 仅 `(app, miniapp).on_new_login='replace'` 例外（replace_scope 已被 179350 归一）。
 */
async function restorePolicyRealmSchema(): Promise<void> {
  await normalizePolicyTable()
  await new AuthClientPolicyRealm1793550000000().up(pg)
  await new DropAdminMobileClient1793560000000().up(pg)
  await new AuthClientPolicyChannels1793570000000().up(pg)
  await new EnableAppWebDesktopClients1793580000000().up(pg)
  await new EnableStandardCapForDesktopMobile1793590000000().up(pg)
  await new EnableMiniappWasmCapOpaque1793600000000().up(pg)

  await pg.query(
    `UPDATE auth_client_policy
        SET allow_concurrent = NULL,
            share_token = NULL,
            max_sessions = NULL,
            on_new_login = NULL,
            replace_scope = NULL,
            absolute_ttl_seconds = NULL,
            require_device = NULL,
            require_sign = NULL,
            require_cap = NULL,
            require_mfa = NULL,
            allowed_login_channels = NULL,
            require_mfa_setup = NULL,
            status = true,
            updated_at = now()`,
  )
  await pg.query(
    `UPDATE auth_client_policy
        SET on_new_login = 'replace'
      WHERE realm = 'app' AND client_type = 'miniapp'`,
  )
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

  // K7c 已删除策略行 / 收窄 RT CHECK：179352 down 的另外两条护栏已由 179356 覆盖，
  // 这里只保留审计历史（不可变）仍会阻止回退的用例。
})

describe('179355 K7b 策略表 realm 化', () => {
  it('UP 幂等：K7c 库上重复执行不报错，行矩阵不漂移（已启用行不被翻回 false）', async () => {
    const migration = new AuthClientPolicyRealm1793550000000()
    await expect(migration.up(pg)).resolves.toBeUndefined()
    await expect(migration.up(pg)).resolves.toBeUndefined()

    const rows: Array<{ realm: string; client_type: string; status: boolean }> = await pg.query(
      `SELECT realm, client_type, status FROM auth_client_policy
        WHERE (realm, client_type) IN (('admin', 'miniapp'), ('admin', 'mobile-app'))`,
    )
    expect(
      rows.map((row) => `${row.realm}:${row.client_type}:${String(row.status)}`).sort(),
    ).toEqual(['admin:miniapp:true', 'admin:mobile-app:true'])
  })

  it('pre-K7b 形态（无 realm 列）→ 回填 legacy realm + 追加 admin native 占位行', async () => {
    await normalizePolicyTable()
    expect(await columnExists('auth_client_policy', 'realm')).toBe(false)

    // 历史 pre-K7b 库仍有 admin-mobile 行（179352 种子）；normalize 会按 K7c 基线清掉，
    // 这里显式补回，验证 179355 的 legacy 回填仍覆盖该历史值。
    await pg.query(
      `INSERT INTO auth_client_policy (client_type, status)
       VALUES ('admin-mobile', true)
       ON CONFLICT (client_type) DO NOTHING`,
    )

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
      // K7c 已把 admin native 行启用；179355 down 只接受 K7b 的停用占位形态。
      await runner.query(
        `UPDATE auth_client_policy SET status = false
          WHERE realm = 'admin' AND client_type IN ('miniapp', 'mobile-app')`,
      )
      // 当前 (app, admin-web/desktop) 行让 client_type 跨 realm 重复；真实 revert
      // 顺序会先跑 179358/179357 down（停用 → 删占位行 + 列），这里同样先撤销再回退 179355。
      await new EnableAppWebDesktopClients1793580000000().down(runner)
      await new AuthClientPolicyChannels1793570000000().down(runner)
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

describe('179356 K7c 移除 admin-mobile', () => {
  async function constraintDef(conname: string): Promise<string | null> {
    const rows: Array<{ def: string }> = await pg.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
      [conname],
    )
    return rows[0]?.def ?? null
  }

  /**
   * 构造一条 K7c 前的 admin-mobile RT 行（历史会话）。
   * 当前 CHECK 已是四端，必须先临时放宽；返回 jti / deviceId 供用例清理。
   * 依赖集成库的 sys_user seed（RT 的 user_id / device_id 都有 FK）。
   */
  async function seedAdminMobileRt(): Promise<{ jti: string; deviceId: string }> {
    const users: Array<{ id: string }> = await pg.query(
      'SELECT id FROM sys_user ORDER BY id LIMIT 1',
    )
    const userId = users[0]?.id
    if (userId === undefined) {
      throw new Error('集成库缺少 sys_user seed，无法构造 admin-mobile RT 夹具')
    }

    const label = `b7c-admin-mobile-rt-${Date.now()}`
    const deviceId = `d1_${createHash('sha256').update(label).digest('hex').slice(0, 32)}`
    const jti = label

    await pg.query(
      `INSERT INTO sys_device (device_name, device_id, device_info, ip_history)
       VALUES ($1, $2, '{}'::jsonb, ARRAY[]::text[])`,
      [`${label}-name`, deviceId],
    )
    try {
      await pg.query('ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type')
      await pg.query(
        `ALTER TABLE auth_refresh_token
           ADD CONSTRAINT ck_rt_client_type CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,
      )
      await pg.query(
        `INSERT INTO auth_refresh_token
           (jti, user_id, device_id, encrypted_token, expired_at, client_type, realm)
         VALUES ($1, $2, $3, $4, now() + interval '1 hour', 'admin-mobile', 'admin')`,
        [jti, userId, deviceId, `enc-${jti}`],
      )

      return { jti, deviceId }
    } catch (error) {
      await restoreRtClientTypeCheck().catch(() => undefined)
      await pg.query('DELETE FROM auth_refresh_token WHERE jti = $1', [jti]).catch(() => undefined)
      await pg
        .query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
        .catch(() => undefined)
      throw error
    }
  }

  /** ck_rt_client_type 恢复为 K7c 四端；失败路径也要执行，别把放宽的 CHECK 留给后续 spec */
  async function restoreRtClientTypeCheck(): Promise<void> {
    const def = await constraintDef('ck_rt_client_type')
    if (def !== null && !def.includes('admin-mobile')) return
    await pg.query('ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type')
    await pg.query(
      `ALTER TABLE auth_refresh_token
         ADD CONSTRAINT ck_rt_client_type CHECK (${CLIENT_TYPE_CHECK_FOUR})`,
    )
  }

  it('UP 幂等：重复执行不报错；admin-mobile 策略/RT 清零，admin native 启用，CHECK 收窄', async () => {
    // 上一组构造 pre-K7b 形态时临时放宽过 CHECK；afterEach 必须已恢复四端（不污染共享库）
    expect(
      await constraintDef('ck_client_policy_client_type'),
      'afterEach 必须恢复 K7c 四端 CHECK',
    ).not.toContain('admin-mobile')

    const migration = new DropAdminMobileClient1793560000000()
    const rtFixture = await seedAdminMobileRt()
    try {
      await expect(migration.up(pg)).resolves.toBeUndefined()
      await expect(migration.up(pg)).resolves.toBeUndefined()

      // RT 清零：用真实 admin-mobile 行验证 DELETE 腿（不只是策略行）
      expect(
        await pg.query('SELECT jti FROM auth_refresh_token WHERE jti = $1', [rtFixture.jti]),
      ).toEqual([])

      const policy = await pg.query(
        `SELECT realm, client_type, status FROM auth_client_policy
          WHERE client_type = 'admin-mobile'`,
      )
      expect(policy).toEqual([])
      expect(await constraintDef('ck_client_policy_client_type')).not.toContain('admin-mobile')
      expect(await constraintDef('ck_rt_client_type')).not.toContain('admin-mobile')
      // 审计历史值不可变：CHECK 继续接受 admin-mobile（代码不再写）
      expect(await constraintDef('ck_log_auth_client_type')).toContain('admin-mobile')

      const native = await pg.query(
        `SELECT realm, client_type, status FROM auth_client_policy
          WHERE realm = 'admin' AND client_type IN ('miniapp', 'mobile-app')
          ORDER BY client_type`,
      )
      expect(native).toEqual([
        { realm: 'admin', client_type: 'miniapp', status: true },
        { realm: 'admin', client_type: 'mobile-app', status: true },
      ])
    } finally {
      // UP 若中途失败，CHECK 可能停在放宽状态；恢复四端，别把共享库留给后续 spec
      await restoreRtClientTypeCheck()
      await pg.query('DELETE FROM auth_refresh_token WHERE jti = $1', [rtFixture.jti])
      await pg.query('DELETE FROM sys_device WHERE device_id = $1', [rtFixture.deviceId])
    }
  })

  it('DOWN：恢复 admin-mobile CHECK 与策略种子行、admin native 退回 status=false（事务内验证后回滚）', async () => {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await new DropAdminMobileClient1793560000000().down(runner)

      const restored = await runner.query(
        `SELECT realm, client_type, status, max_sessions FROM auth_client_policy
          WHERE realm = 'admin' AND client_type = 'admin-mobile'`,
      )
      expect(restored).toEqual([
        { realm: 'admin', client_type: 'admin-mobile', status: true, max_sessions: null },
      ])

      const native = await runner.query(
        `SELECT client_type, status FROM auth_client_policy
          WHERE realm = 'admin' AND client_type IN ('miniapp', 'mobile-app')
          ORDER BY client_type`,
      )
      expect(native).toEqual([
        { client_type: 'miniapp', status: false },
        { client_type: 'mobile-app', status: false },
      ])

      const defs: Array<{ conname: string; def: string }> = await runner.query(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conname IN ('ck_rt_client_type', 'ck_client_policy_client_type')`,
      )
      for (const row of defs) {
        expect(row.def, row.conname).toContain('admin-mobile')
      }

      // 再跑 UP 应恢复 K7c 终态（幂等）
      await new DropAdminMobileClient1793560000000().up(runner)
      const afterUp = await runner.query(
        `SELECT client_type, status FROM auth_client_policy
          WHERE realm = 'admin' AND client_type IN ('miniapp', 'mobile-app')
          ORDER BY client_type`,
      )
      expect(afterUp).toEqual([
        { client_type: 'miniapp', status: true },
        { client_type: 'mobile-app', status: true },
      ])
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })

  it('UP：admin-mobile 策略行被改成显式配置 → 响亮失败（不静默丢配置）', async () => {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      // K7c 的 CHECK 已不接受 admin-mobile；本用例在事务内先放宽再插配置行。
      await runner.query(
        `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type`,
      )
      await runner.query(
        `ALTER TABLE auth_client_policy ADD CONSTRAINT ck_client_policy_client_type
           CHECK (client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app'))`,
      )
      await runner.query(
        `INSERT INTO auth_client_policy (realm, client_type, max_sessions, status)
         VALUES ('admin', 'admin-mobile', 7, true)`,
      )

      await expect(new DropAdminMobileClient1793560000000().up(runner)).rejects.toThrow(/显式配置/)
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })

  it('UP：K7b 占位行带显式配置时启用并保留配置（与 DOWN guard 不对称是有意的）', async () => {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      // K7b 形态：占位行 status=false，但运维已通过管理 API 预配字段
      //（停用端允许配置 —— 见 validateClientPolicyCandidate 的 status=false 豁免）。
      await runner.query(
        `UPDATE auth_client_policy
            SET status = false, max_sessions = 7
          WHERE realm = 'admin' AND client_type = 'miniapp'`,
      )

      await expect(new DropAdminMobileClient1793560000000().up(runner)).resolves.toBeUndefined()

      const rows = await runner.query(
        `SELECT status, max_sessions, require_mfa
           FROM auth_client_policy
          WHERE realm = 'admin' AND client_type = 'miniapp'`,
      )
      // UP 只翻 status；显式配置原样保留（realm floor 在运行时强制 MFA/device/sign）
      expect(rows).toEqual([{ status: true, max_sessions: 7, require_mfa: null }])

      // 同一行回滚 DOWN 会拒绝：停用现役行会让配置失效（不静默丢配置），
      // 与 UP「启用即保留配置」构成有意的不对称。
      await expect(new DropAdminMobileClient1793560000000().down(runner)).rejects.toThrow(
        /已有显式配置/,
      )
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })

  it('DOWN：admin native 行已有显式配置 → 响亮失败（不静默丢配置）', async () => {
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await runner.query(
        `UPDATE auth_client_policy SET max_sessions = 7
          WHERE realm = 'admin' AND client_type = 'miniapp'`,
      )
      await expect(new DropAdminMobileClient1793560000000().down(runner)).rejects.toThrow(
        /已有显式配置/,
      )
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })
})

describe('179358 启用 app×Web 双端', () => {
  it('UP 幂等：两行 status=true 且配置列保持 NULL（幂等重复执行不报错）', async () => {
    const migration = new EnableAppWebDesktopClients1793580000000()
    await expect(migration.up(pg)).resolves.toBeUndefined()
    await expect(migration.up(pg)).resolves.toBeUndefined()

    const rows: Array<{ realm: string; client_type: string; status: boolean }> = await pg.query(
      `SELECT realm, client_type, status FROM auth_client_policy
        WHERE realm = 'app' AND client_type IN ('admin-web', 'admin-desktop')
        ORDER BY client_type`,
    )
    expect(rows).toEqual([
      { realm: 'app', client_type: 'admin-desktop', status: true },
      { realm: 'app', client_type: 'admin-web', status: true },
    ])
  })

  it('DOWN：显式配置时响亮失败；未配置时退回 status=false 且可再 UP 恢复', async () => {
    const configuredRunner = dataSource.createQueryRunner()
    await configuredRunner.connect()
    try {
      await configuredRunner.startTransaction()
      await configuredRunner.query(
        `UPDATE auth_client_policy SET max_sessions = 7
          WHERE realm = 'app' AND client_type = 'admin-web'`,
      )
      await expect(
        new EnableAppWebDesktopClients1793580000000().down(configuredRunner),
      ).rejects.toThrow(/显式配置/)
    } finally {
      if (configuredRunner.isTransactionActive) await configuredRunner.rollbackTransaction()
      await configuredRunner.release()
    }

    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await new EnableAppWebDesktopClients1793580000000().down(runner)
      const afterDown = await runner.query(
        `SELECT client_type, status FROM auth_client_policy
          WHERE realm = 'app' AND client_type IN ('admin-web', 'admin-desktop')
          ORDER BY client_type`,
      )
      expect(afterDown).toEqual([
        { client_type: 'admin-desktop', status: false },
        { client_type: 'admin-web', status: false },
      ])

      await new EnableAppWebDesktopClients1793580000000().up(runner)
      const afterUp = await runner.query(
        `SELECT client_type, status FROM auth_client_policy
          WHERE realm = 'app' AND client_type IN ('admin-web', 'admin-desktop')
          ORDER BY client_type`,
      )
      expect(afterUp).toEqual([
        { client_type: 'admin-desktop', status: true },
        { client_type: 'admin-web', status: true },
      ])
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })
})

describe('179359 desktop / mobile-app 标准 CAP 归一', () => {
  it('UP：四行 require_cap 重置为 NULL（保留其它显式配置）且幂等', async () => {
    const migration = new EnableStandardCapForDesktopMobile1793590000000()

    await pg.query(
      `UPDATE auth_client_policy
          SET require_cap = false, max_sessions = 7
        WHERE realm IN ('admin', 'app')
          AND client_type IN ('admin-desktop', 'mobile-app')`,
    )
    // 非目标端保持显式值（admin-web / miniapp 不应被本迁移改写）
    await pg.query(
      `UPDATE auth_client_policy
          SET require_cap = false
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )

    await expect(migration.up(pg)).resolves.toBeUndefined()
    await expect(migration.up(pg)).resolves.toBeUndefined()

    const rows: Array<{
      realm: string
      client_type: string
      require_cap: boolean | null
      max_sessions: number | null
    }> = await pg.query(
      `SELECT realm, client_type, require_cap, max_sessions
         FROM auth_client_policy
        ORDER BY realm, client_type`,
    )
    const byKey = new Map(rows.map((row) => [`${row.realm}:${row.client_type}`, row]))

    for (const key of [
      'admin:admin-desktop',
      'app:admin-desktop',
      'admin:mobile-app',
      'app:mobile-app',
    ]) {
      expect(byKey.get(key)?.require_cap, key).toBeNull()
      // 只改 require_cap，不动其它显式配置
      expect(byKey.get(key)?.max_sessions, key).toBe(7)
    }

    expect(byKey.get('admin:admin-web')?.require_cap).toBe(false)
    expect(byKey.get('admin:miniapp')?.require_cap).toBeNull()
    expect(byKey.get('app:miniapp')?.require_cap).toBeNull()
  })

  it('UP：缺行时按全 NULL + status=true 补齐四行', async () => {
    await pg.query(
      "DELETE FROM auth_client_policy WHERE realm = 'app' AND client_type = 'mobile-app'",
    )
    await pg.query(
      "DELETE FROM auth_client_policy WHERE realm = 'admin' AND client_type = 'admin-desktop'",
    )

    await expect(
      new EnableStandardCapForDesktopMobile1793590000000().up(pg),
    ).resolves.toBeUndefined()

    const rows: Array<{
      realm: string
      client_type: string
      status: boolean
      max_sessions: number | null
    }> = await pg.query(
      `SELECT realm, client_type, status, max_sessions
           FROM auth_client_policy
          WHERE (realm = 'app' AND client_type = 'mobile-app')
             OR (realm = 'admin' AND client_type = 'admin-desktop')
          ORDER BY realm, client_type`,
    )
    expect(rows).toEqual([
      { realm: 'admin', client_type: 'admin-desktop', status: true, max_sessions: null },
      { realm: 'app', client_type: 'mobile-app', status: true, max_sessions: null },
    ])
  })

  it('DOWN：还原 require_cap=NULL（可继续回退 179357/179356 的守卫）；显式配置时响亮失败', async () => {
    // 显式配置护栏（事务内回滚，不污染共享库）
    const guardedRunner = dataSource.createQueryRunner()
    await guardedRunner.connect()
    try {
      await guardedRunner.startTransaction()
      await guardedRunner.query(
        `UPDATE auth_client_policy SET require_cap = true
          WHERE realm = 'app' AND client_type = 'admin-desktop'`,
      )
      await expect(
        new EnableStandardCapForDesktopMobile1793590000000().down(guardedRunner),
      ).rejects.toThrow(/显式/)
    } finally {
      if (guardedRunner.isTransactionActive) await guardedRunner.rollbackTransaction()
      await guardedRunner.release()
    }

    const falseRunner = dataSource.createQueryRunner()
    await falseRunner.connect()
    try {
      await falseRunner.startTransaction()
      await falseRunner.query(
        `UPDATE auth_client_policy SET require_cap = false
          WHERE realm = 'admin' AND client_type = 'mobile-app'`,
      )
      await expect(
        new EnableStandardCapForDesktopMobile1793590000000().down(falseRunner),
      ).rejects.toThrow(/显式/)
    } finally {
      if (falseRunner.isTransactionActive) await falseRunner.rollbackTransaction()
      await falseRunner.release()
    }

    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await new EnableStandardCapForDesktopMobile1793590000000().down(runner)
      const rows: Array<{ realm: string; client_type: string; require_cap: boolean | null }> =
        await runner.query(
          `SELECT realm, client_type, require_cap
             FROM auth_client_policy
            WHERE realm IN ('admin', 'app')
              AND client_type IN ('admin-desktop', 'mobile-app')
            ORDER BY realm, client_type`,
        )
      expect(rows.map((row) => `${row.realm}:${row.client_type}`)).toEqual([
        'admin:admin-desktop',
        'admin:mobile-app',
        'app:admin-desktop',
        'app:mobile-app',
      ])
      for (const row of rows) {
        expect(row.require_cap, `${row.realm}:${row.client_type}`).toBeNull()
      }

      await new EnableStandardCapForDesktopMobile1793590000000().up(runner)
      const afterUp: Array<{ require_cap: boolean | null }> = await runner.query(
        `SELECT require_cap FROM auth_client_policy
          WHERE realm IN ('admin', 'app')
            AND client_type IN ('admin-desktop', 'mobile-app')`,
      )
      for (const row of afterUp) {
        expect(row.require_cap).toBeNull()
      }
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })
})

describe('179360 miniapp 标准 CAP / OPAQUE 归一', () => {
  it('UP：两行 require_cap 重置为 NULL 且 status=true（保留其它显式配置）且幂等', async () => {
    const migration = new EnableMiniappWasmCapOpaque1793600000000()

    await pg.query(
      `UPDATE auth_client_policy
          SET require_cap = false, max_sessions = 7, status = false
        WHERE realm IN ('admin', 'app') AND client_type = 'miniapp'`,
    )
    // 非目标端保持显式值（admin-web 不应被本迁移改写）
    await pg.query(
      `UPDATE auth_client_policy
          SET require_cap = false
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )

    await expect(migration.up(pg)).resolves.toBeUndefined()
    await expect(migration.up(pg)).resolves.toBeUndefined()

    const rows: Array<{
      realm: string
      client_type: string
      require_cap: boolean | null
      max_sessions: number | null
      status: boolean
    }> = await pg.query(
      `SELECT realm, client_type, require_cap, max_sessions, status
         FROM auth_client_policy
        ORDER BY realm, client_type`,
    )
    const byKey = new Map(rows.map((row) => [`${row.realm}:${row.client_type}`, row]))

    for (const key of ['admin:miniapp', 'app:miniapp']) {
      expect(byKey.get(key)?.require_cap, key).toBeNull()
      expect(byKey.get(key)?.status, key).toBe(true)
      // 只改 require_cap / status，不动其它显式配置
      expect(byKey.get(key)?.max_sessions, key).toBe(7)
    }

    expect(byKey.get('admin:admin-web')?.require_cap).toBe(false)
  })

  it('UP：缺行时按全 NULL + status=true 补齐两行', async () => {
    await pg.query("DELETE FROM auth_client_policy WHERE realm = 'app' AND client_type = 'miniapp'")
    await pg.query(
      "DELETE FROM auth_client_policy WHERE realm = 'admin' AND client_type = 'miniapp'",
    )

    await expect(new EnableMiniappWasmCapOpaque1793600000000().up(pg)).resolves.toBeUndefined()

    const rows: Array<{
      realm: string
      client_type: string
      status: boolean
      require_cap: boolean | null
      max_sessions: number | null
    }> = await pg.query(
      `SELECT realm, client_type, status, require_cap, max_sessions
         FROM auth_client_policy
        WHERE client_type = 'miniapp'
        ORDER BY realm`,
    )
    expect(rows).toEqual([
      {
        realm: 'admin',
        client_type: 'miniapp',
        status: true,
        require_cap: null,
        max_sessions: null,
      },
      {
        realm: 'app',
        client_type: 'miniapp',
        status: true,
        require_cap: null,
        max_sessions: null,
      },
    ])
  })

  it('DOWN：还原 require_cap=NULL（可继续回退 179359）；显式配置时响亮失败', async () => {
    const guardedRunner = dataSource.createQueryRunner()
    await guardedRunner.connect()
    try {
      await guardedRunner.startTransaction()
      await guardedRunner.query(
        `UPDATE auth_client_policy SET require_cap = true
          WHERE realm = 'admin' AND client_type = 'miniapp'`,
      )
      await expect(
        new EnableMiniappWasmCapOpaque1793600000000().down(guardedRunner),
      ).rejects.toThrow(/显式/)
    } finally {
      if (guardedRunner.isTransactionActive) await guardedRunner.rollbackTransaction()
      await guardedRunner.release()
    }

    const falseRunner = dataSource.createQueryRunner()
    await falseRunner.connect()
    try {
      await falseRunner.startTransaction()
      await falseRunner.query(
        `UPDATE auth_client_policy SET require_cap = false
          WHERE realm = 'app' AND client_type = 'miniapp'`,
      )
      await expect(new EnableMiniappWasmCapOpaque1793600000000().down(falseRunner)).rejects.toThrow(
        /显式/,
      )
    } finally {
      if (falseRunner.isTransactionActive) await falseRunner.rollbackTransaction()
      await falseRunner.release()
    }

    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      await runner.startTransaction()
      await new EnableMiniappWasmCapOpaque1793600000000().down(runner)
      const rows: Array<{ realm: string; require_cap: boolean | null }> = await runner.query(
        `SELECT realm, require_cap FROM auth_client_policy
          WHERE client_type = 'miniapp' ORDER BY realm`,
      )
      expect(rows.map((row) => row.realm)).toEqual(['admin', 'app'])
      for (const row of rows) {
        expect(row.require_cap, row.realm).toBeNull()
      }

      await new EnableMiniappWasmCapOpaque1793600000000().up(runner)
      const afterUp: Array<{ require_cap: boolean | null }> = await runner.query(
        `SELECT require_cap FROM auth_client_policy WHERE client_type = 'miniapp'`,
      )
      for (const row of afterUp) {
        expect(row.require_cap).toBeNull()
      }
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction()
      await runner.release()
    }
  })
})
