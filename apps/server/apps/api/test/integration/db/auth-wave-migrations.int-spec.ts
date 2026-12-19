import type { QueryRunner } from 'typeorm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RefreshTokenActiveExpiredIndex2026121900000 } from '../../../migrations/20261219-RefreshTokenActiveExpiredIndex'
import { AuthWechatMiniapp1793490000000 } from '../../../migrations/1793490000000-AuthWechatMiniapp'
import { PolicyCenter1793610000000 } from '../../../migrations/1793610000000-PolicyCenter'
import { PolicyCenterBackfill1793630000000 } from '../../../migrations/1793630000000-PolicyCenterBackfill'

/**
 * 新波次迁移的真实 PG 可逆/幂等/残余约束验证（事务内执行并回滚，不污染共享集成库）：
 * 179349 微信小程序基座（表/索引/CHECK/app-user/策略行/唯一键）；
 * 179361 Policy Center（down 清空三表、up 幂等、约束/唯一键生效、无默认残余行）。
 */

function envValue(key: string): string {
  const envPath = resolve(process.cwd(), 'env-local', '.env.development')
  const text = readFileSync(envPath, 'utf8')
  const line = text.split(/\r?\n/).find((item) => item.startsWith(`${key}=`))
  if (line === undefined) throw new Error(`[auth-wave-migrations] ${envPath} 缺少 ${key}`)
  return line.slice(key.length + 1).trim()
}

const database = process.env.DATABASE_PG_NAME ?? ''
if (!database.startsWith('walnut_admin_it_')) {
  throw new Error(`[auth-wave-migrations] 拒绝连接非本轮集成库：${database}`)
}

const dataSource = new DataSource({
  type: 'postgres',
  host: envValue('DATABASE_PG_HOST'),
  port: Number.parseInt(envValue('DATABASE_PG_PORT'), 10),
  username: envValue('DATABASE_PG_USER'),
  password: envValue('DATABASE_PG_PASS'),
  database,
  entities: [],
  synchronize: false,
  migrations: [],
  logging: ['error'],
})

let runner: QueryRunner

async function withTransaction<T>(fn: () => Promise<T>): Promise<T> {
  await runner.startTransaction()
  try {
    return await fn()
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction()
  }
}

let savepointCounter = 0

/** 在事务内制造一次预期失败（PG 会中止事务，用 SAVEPOINT 恢复以便继续断言） */
async function expectQueryRejectsCode(sql: string, params: unknown[], code: string): Promise<void> {
  savepointCounter += 1
  const savepoint = `sp_expect_${savepointCounter}`
  await runner.query(`SAVEPOINT ${savepoint}`)
  let caught: unknown = null
  try {
    await runner.query(sql, params)
  } catch (error) {
    caught = error
  }
  await runner.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
  await runner.query(`RELEASE SAVEPOINT ${savepoint}`)
  if (caught === null) {
    throw new Error(`expected query to fail with ${code}: ${sql}`)
  }
  expect(caught).toMatchObject({ code })
}

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await runner.query(sql, params)) as T[]
}

async function constraintDef(name: string): Promise<string | null> {
  const rows: Array<{ def: string }> = await runner.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
    [name],
  )
  return rows[0]?.def ?? null
}

async function indexNames(table: string): Promise<string[]> {
  const rows: Array<{ indexname: string }> = await runner.query(
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
    [table],
  )
  return rows.map((row) => row.indexname)
}

beforeAll(async () => {
  await dataSource.initialize()
  runner = dataSource.createQueryRunner()
  await runner.connect()
})

afterAll(async () => {
  await runner?.release()
  await dataSource.destroy()
})

describe('179349 微信小程序基座迁移（真实 PG，事务回滚）', () => {
  it('最终态：表/索引/CHECK/app-user 角色/策略行都在；wechat 行唯一键强制', async () => {
    await withTransaction(async () => {
      const table = await runner.query(`SELECT to_regclass('public.sys_user_wechat') AS name`)
      expect(table[0]?.name).toBe('sys_user_wechat')

      const indexes = await indexNames('sys_user_wechat')
      expect(indexes).toEqual(
        expect.arrayContaining([
          'uq_user_wechat_app_openid',
          'idx_user_wechat_user',
          'idx_user_wechat_unionid',
        ]),
      )

      const check = await constraintDef('ck_log_auth_type')
      expect(check).toContain('wechat')
      expect(check).toContain('opaque')

      const roleRows = await queryRows<{
        role_name: string
        realm: string
        data_scope: number
        status: boolean
      }>(
        `SELECT role_name, realm, data_scope, status FROM sys_role
          WHERE id = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'`,
      )
      expect(roleRows).toEqual([
        { role_name: 'app-user', realm: 'app', data_scope: 5, status: true },
      ])

      const policyRows = await queryRows<{
        realm: string
        on_new_login: string | null
        replace_scope: string | null
      }>(
        `SELECT realm, on_new_login, replace_scope FROM auth_client_policy
          WHERE client_type = 'miniapp' ORDER BY realm`,
      )
      const appMini = policyRows.find((row) => row.realm === 'app')
      // 179349 写入 replace/same_client 后，179350 归一化把 replace_scope 清成 NULL
      expect(appMini).toMatchObject({ on_new_login: 'replace', replace_scope: null })
      expect(policyRows.find((row) => row.realm === 'admin')).toEqual({
        realm: 'admin',
        on_new_login: null,
        replace_scope: null,
      })

      const [seedUser] = await queryRows<{ id: string }>(
        'SELECT id FROM sys_user ORDER BY id LIMIT 1',
      )
      expect(seedUser?.id).toBeDefined()
      await runner.query(
        `INSERT INTO sys_user_wechat (user_id, app_id, openid, unionid, status)
         VALUES ($1, 'wx-wave-app', 'wave-openid-1', 'wave-union-1', true)`,
        [seedUser!.id],
      )
      await expectQueryRejectsCode(
        `INSERT INTO sys_user_wechat (user_id, app_id, openid, status)
         VALUES ($1, 'wx-wave-app', 'wave-openid-1', true)`,
        [seedUser!.id],
        '23505',
      )
      // 同一 openid 不同 app_id 可共存
      await expect(
        runner.query(
          `INSERT INTO sys_user_wechat (user_id, app_id, openid, status)
           VALUES ($1, 'wx-wave-app-2', 'wave-openid-1', true)`,
          [seedUser!.id],
        ),
      ).resolves.toBeDefined()
    })
  })

  it('最终态重放 UP：只作用于 app:miniapp，admin:miniapp 与已归一 replace_scope 不变', async () => {
    await withTransaction(async () => {
      const before = await queryRows<{
        realm: string
        on_new_login: string | null
        replace_scope: string | null
      }>(
        `SELECT realm, on_new_login, replace_scope FROM auth_client_policy
          WHERE client_type = 'miniapp' ORDER BY realm`,
      )
      expect(before).toEqual([
        { realm: 'admin', on_new_login: null, replace_scope: null },
        { realm: 'app', on_new_login: 'replace', replace_scope: null },
      ])

      await new AuthWechatMiniapp1793490000000().up(runner)

      const after = await queryRows<{
        realm: string
        on_new_login: string | null
        replace_scope: string | null
      }>(
        `SELECT realm, on_new_login, replace_scope FROM auth_client_policy
          WHERE client_type = 'miniapp' ORDER BY realm`,
      )
      expect(after).toEqual(before)
    })
  })

  it('down → up → up：可逆、幂等（旧 CHECK 往返；角色/表/策略恢复，仅 app:miniapp）', async () => {
    await withTransaction(async () => {
      // 先清掉测试事务内可能存在的 wechat 审计行（共享库其它 spec 可能写过）
      await runner.query("DELETE FROM sys_log_auth WHERE type = 'wechat'")
      // down 只在 app-user 角色无人绑定时删除角色（有绑定则保留，避免静默清空
      // sys_user_role）；共享库里其它 spec 建过 app 用户并留了 junction，这里在事务内
      // 清掉绑定以验证「无绑定」分支（事务回滚，不改共享库）。
      await runner.query(
        `DELETE FROM sys_user_role WHERE role_id = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'`,
      )

      await new AuthWechatMiniapp1793490000000().down(runner)
      expect(
        (await runner.query(`SELECT to_regclass('public.sys_user_wechat') AS name`))[0]?.name,
      ).toBeNull()
      const afterDownCheck = await constraintDef('ck_log_auth_type')
      expect(afterDownCheck).not.toContain('wechat')
      const roleAfterDown = await runner.query(
        `SELECT id FROM sys_role WHERE id = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'`,
      )
      expect(roleAfterDown).toEqual([])
      const downPolicies = await queryRows<{
        realm: string
        on_new_login: string | null
        replace_scope: string | null
      }>(
        `SELECT realm, on_new_login, replace_scope FROM auth_client_policy
          WHERE client_type = 'miniapp' ORDER BY realm`,
      )
      expect(downPolicies).toEqual([
        { realm: 'admin', on_new_login: null, replace_scope: null },
        { realm: 'app', on_new_login: 'reject', replace_scope: 'same_client' },
      ])

      await new AuthWechatMiniapp1793490000000().up(runner)
      await new AuthWechatMiniapp1793490000000().up(runner) // 幂等重放

      expect(
        (await runner.query(`SELECT to_regclass('public.sys_user_wechat') AS name`))[0]?.name,
      ).toBe('sys_user_wechat')
      const afterUpCheck = await constraintDef('ck_log_auth_type')
      expect(afterUpCheck).toContain('wechat')
      expect(afterUpCheck).toContain('opaque')
      const roleAfterUp = await queryRows<{ role_name: string; realm: string }>(
        `SELECT role_name, realm FROM sys_role WHERE id = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'`,
      )
      expect(roleAfterUp).toEqual([{ role_name: 'app-user', realm: 'app' }])
      const upPolicies = await queryRows<{
        realm: string
        on_new_login: string | null
        replace_scope: string | null
      }>(
        `SELECT realm, on_new_login, replace_scope FROM auth_client_policy
          WHERE client_type = 'miniapp' ORDER BY realm`,
      )
      expect(upPolicies).toEqual([
        { realm: 'admin', on_new_login: null, replace_scope: null },
        { realm: 'app', on_new_login: 'replace', replace_scope: 'same_client' },
      ])
      const indexes = await indexNames('sys_user_wechat')
      expect(indexes).toEqual(
        expect.arrayContaining(['uq_user_wechat_app_openid', 'idx_user_wechat_user']),
      )
    })
  })

  it('down 数据保护：存在 wechat 登录审计行时拒绝回滚 CHECK（不静默丢审计）', async () => {
    await withTransaction(async () => {
      const [user] = await queryRows<{ id: string }>('SELECT id FROM sys_user ORDER BY id LIMIT 1')
      await runner.query(
        `INSERT INTO sys_log_auth (user_id, user_name, type, success, identifier, realm, client_type)
         VALUES ($1, 'wave', 'wechat', true, 'wave', 'app', 'miniapp')`,
        [user!.id],
      )
      await expect(new AuthWechatMiniapp1793490000000().down(runner)).rejects.toThrow()
    })
  })
})

describe('179361 Policy Center 迁移（真实 PG，事务回滚）', () => {
  it('down 删三表 → up 幂等重建；约束/唯一键生效；不产生默认/残余行', async () => {
    await withTransaction(async () => {
      await new PolicyCenter1793610000000().up(runner)

      // 先造一条残余行，验证 down 真正清空且 up 不恢复
      await runner.query(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ('app.auth.wave.probe', '{"x":1}'::jsonb, 1)`,
      )
      await runner.query(
        `INSERT INTO sys_policy_mode (policy_key, scope_key, mode, version)
         VALUES ('app.auth.wave.probe', '{}', 'enforce', 1)`,
      )
      await runner.query(
        `INSERT INTO sys_policy_revision
           (kind, policy_key, scope, scope_key, before, after, reason, mode, version)
         VALUES ('family-value', 'app.auth.wave.probe', '{}'::jsonb, '{}', NULL, NULL, 'probe', 'enforce', 1)`,
      )

      await new PolicyCenter1793610000000().down(runner)
      for (const table of ['sys_policy_value', 'sys_policy_revision', 'sys_policy_mode']) {
        const rows = await runner.query(`SELECT to_regclass('public.${table}') AS name`)
        expect(rows[0]?.name, table).toBeNull()
      }
      // down 幂等（IF EXISTS）
      await expect(new PolicyCenter1793610000000().down(runner)).resolves.toBeUndefined()

      await new PolicyCenter1793610000000().up(runner)
      await new PolicyCenter1793610000000().up(runner) // up 幂等

      for (const table of ['sys_policy_value', 'sys_policy_revision', 'sys_policy_mode']) {
        const rows = await runner.query(`SELECT to_regclass('public.${table}') AS name`)
        expect(rows[0]?.name, table).toBe(table)
        const counts = await queryRows<{ c: number }>(`SELECT count(*)::int AS c FROM ${table}`)
        expect(counts[0]?.c, `${table} residual`).toBe(0)
      }

      const indexes = [
        ...(await indexNames('sys_policy_value')),
        ...(await indexNames('sys_policy_revision')),
        ...(await indexNames('sys_policy_mode')),
      ]
      expect(indexes).toEqual(
        expect.arrayContaining([
          'uq_policy_value_policy_key',
          'uq_policy_revision_kind_key_scope_version',
          'idx_policy_revision_policy_key',
          'idx_policy_mode_policy_key',
        ]),
      )

      // 约束：非法 mode / kind 拒绝；唯一键冲突拒绝；version 必须 > 0
      await expectQueryRejectsCode(
        `INSERT INTO sys_policy_mode (policy_key, scope_key, mode, version)
         VALUES ('k', '{}', 'audit', 1)`,
        [],
        '23514',
      )
      await expectQueryRejectsCode(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ('k', '{}'::jsonb, 0)`,
        [],
        '23514',
      )
      await runner.query(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ('k-dup', '{}'::jsonb, 1)`,
      )
      await expectQueryRejectsCode(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ('k-dup', '{}'::jsonb, 1)`,
        [],
        '23505',
      )
      await expectQueryRejectsCode(
        `INSERT INTO sys_policy_revision
           (kind, policy_key, scope_key, reason, mode, version)
         VALUES ('unknown-kind', 'k', '{}', 'r', 'enforce', 1)`,
        [],
        '23514',
      )
    })
  })
})

describe('179363 Policy Center legacy app_setting 回填（真实 PG，事务回滚）', () => {
  const KEYS = [
    'app.auth.email',
    'app.auth.opaque',
    'app.auth.github',
    'app.global.osWhiteList',
    'app.functional.role',
    'app.auth.qrcode',
    'app.auth.google',
  ] as const

  it('复制合法 legacy 行并归一；已有 policy 行优先；畸形跳过；幂等；down 不删数据', async () => {
    await withTransaction(async () => {
      await new PolicyCenter1793610000000().up(runner)
      await runner.query('DELETE FROM app_setting WHERE setting_key = ANY($1::text[])', [[...KEYS]])
      await runner.query('DELETE FROM sys_policy_value WHERE policy_key = ANY($1::text[])', [
        [...KEYS],
      ])

      // 已存在权威行：回填必须保留原值 / 版本
      await runner.query(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ('app.auth.github', '{"authEnable":0,"newUserSignup":0}'::jsonb, 3)`,
      )

      const legacyRows: Array<[string, string, string]> = [
        [
          'app.auth.email',
          '{"authEnable":"0","sendEnable":"1","verifyFigure":"6","verifyTtl":"300","sendLimit":"5","sendTtl":"600","newUserSignup":"0"}',
          'auth',
        ],
        ['app.auth.opaque', '{"authEnable":"1","register":"1","forget":"0","change":"1"}', 'auth'],
        ['app.auth.github', '{"authEnable":"1","newUserSignup":"1"}', 'auth'],
        ['app.global.osWhiteList', '["Mobile","Windows","Linux"]', 'global'],
        [
          'app.functional.role',
          '{"scope":"global","defaultRole":"d6e8ca57-1faf-56d7-b090-9ff0c0b78ce6","globalValue":"switchable","localKey":"roleMode"}',
          'functional',
        ],
        ['app.auth.qrcode', '{malformed-json', 'auth'],
        ['app.auth.google', '{"authEnable":"not-a-number"}', 'auth'],
      ]
      for (const [key, value, type] of legacyRows) {
        await runner.query(
          `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
           VALUES ($1, $2, $3, $4)`,
          [`legacy ${key}`, key, value, type],
        )
      }

      const migration = new PolicyCenterBackfill1793630000000()
      await migration.up(runner)

      const rows = await queryRows<{ policy_key: string; value: unknown; version: number }>(
        `SELECT policy_key, value, version FROM sys_policy_value
          WHERE policy_key = ANY($1::text[]) ORDER BY policy_key`,
        [[...KEYS]],
      )
      const byKey = new Map(rows.map((row) => [row.policy_key, row]))

      // 已有行不被 legacy 覆盖
      expect(byKey.get('app.auth.github')).toMatchObject({
        value: { authEnable: 0, newUserSignup: 0 },
        version: 3,
      })
      // 数字字符串归一 + 缺失 dailyLimit 用 descriptor 默认补齐
      expect(byKey.get('app.auth.email')?.value).toEqual({
        authEnable: 0,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      })
      expect(byKey.get('app.auth.opaque')?.value).toEqual({
        authEnable: 1,
        register: 1,
        forget: 0,
        change: 1,
      })
      expect(byKey.get('app.global.osWhiteList')?.value).toEqual(['Mobile', 'Windows', 'Linux'])
      expect(byKey.get('app.functional.role')?.value).toMatchObject({
        scope: 'global',
        globalValue: 'switchable',
        localKey: 'roleMode',
      })
      // 畸形 / 非法值不再跳过（否则运行期回落宽松 descriptor 默认值），持久化 failClosedValue
      expect(byKey.get('app.auth.qrcode')?.value).toBe(0)
      expect(byKey.get('app.auth.google')?.value).toEqual({
        authEnable: 0,
        newUserSignup: 0,
      })

      // 幂等重放：已有行不变（含运行期修改过的值）
      await runner.query(
        `UPDATE sys_policy_value
            SET value = '{"authEnable":1,"sendEnable":0,"verifyFigure":6,"verifyTtl":300,"sendLimit":5,"sendTtl":600,"newUserSignup":0,"dailyLimit":0}'::jsonb,
                version = 4
          WHERE policy_key = 'app.auth.email'`,
      )
      await migration.up(runner)
      const replayRows = await queryRows<{ policy_key: string; value: unknown; version: number }>(
        `SELECT policy_key, value, version FROM sys_policy_value
          WHERE policy_key = ANY($1::text[]) ORDER BY policy_key`,
        [[...KEYS]],
      )
      expect(replayRows).toEqual([
        ...rows
          .map((row) =>
            row.policy_key === 'app.auth.email'
              ? {
                  policy_key: row.policy_key,
                  value: {
                    authEnable: 1,
                    sendEnable: 0,
                    verifyFigure: 6,
                    verifyTtl: 300,
                    sendLimit: 5,
                    sendTtl: 600,
                    newUserSignup: 0,
                    dailyLimit: 0,
                  },
                  version: 4,
                }
              : row,
          )
          .sort((a, b) => a.policy_key.localeCompare(b.policy_key)),
      ])

      // down：非破坏性 no-op（不删除回填/运行期数据）
      const beforeDown = await queryRows<{ policy_key: string; version: number }>(
        'SELECT policy_key, version FROM sys_policy_value WHERE policy_key = ANY($1::text[]) ORDER BY policy_key',
        [[...KEYS]],
      )
      await migration.down(runner)
      const afterDown = await queryRows<{ policy_key: string; version: number }>(
        'SELECT policy_key, version FROM sys_policy_value WHERE policy_key = ANY($1::text[]) ORDER BY policy_key',
        [[...KEYS]],
      )
      expect(afterDown).toEqual(beforeDown)

      // legacy app_setting 行仍保留（非破坏性）
      const legacyCount = await queryRows<{ c: number }>(
        'SELECT count(*)::int AS c FROM app_setting WHERE setting_key = ANY($1::text[])',
        [[...KEYS]],
      )
      expect(legacyCount).toEqual([{ c: 7 }])
    })
  })

  it('空白名单 / 空对象 / 部分对象：门控字段按 failClosed 持久化，调参字段保留默认', async () => {
    const subset = [
      'app.global.osWhiteList',
      'app.auth.email',
      'app.auth.opaque',
      'app.auth.wechat',
    ] as const
    await withTransaction(async () => {
      await runner.query('DELETE FROM app_setting WHERE setting_key = ANY($1::text[])', [
        [...subset],
      ])
      await runner.query('DELETE FROM sys_policy_value WHERE policy_key = ANY($1::text[])', [
        [...subset],
      ])
      const rows: Array<[string, string, string]> = [
        // 空白名单：179363（冻结）按 minItems=1 判非法 → 持久化 failClosedValue []（语义仍 = 全部拒绝）；
        // registry F-06 已把 minItems 改为 0，空数组本身合法。
        ['app.global.osWhiteList', '[]', 'global'],
        // 空对象 → 全部门控 0，调参 default
        ['app.auth.email', '{}', 'auth'],
        // 无关字段被丢弃 → opaque 全部门控 0
        ['app.auth.opaque', '{"newUserSignup":0}', 'auth'],
        // wechat：authEnable/newUserSignup 门控缺失 → 0；limit/ttl 调参保留默认
        ['app.auth.wechat', '{}', 'auth'],
      ]
      for (const [key, value, type] of rows) {
        await runner.query(
          `INSERT INTO app_setting (setting_name, setting_key, setting_value, setting_type)
           VALUES ($1, $2, $3, $4)`,
          [`legacy ${key}`, key, value, type],
        )
      }

      await new PolicyCenterBackfill1793630000000().up(runner)

      const persisted = await queryRows<{ policy_key: string; value: unknown }>(
        `SELECT policy_key, value FROM sys_policy_value
          WHERE policy_key = ANY($1::text[]) ORDER BY policy_key`,
        [[...subset]],
      )
      const byKey = new Map(persisted.map((row) => [row.policy_key, row.value]))
      expect(byKey.get('app.global.osWhiteList')).toEqual([])
      expect(byKey.get('app.auth.email')).toEqual({
        authEnable: 0,
        sendEnable: 0,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      })
      expect(byKey.get('app.auth.opaque')).toEqual({
        authEnable: 0,
        register: 0,
        forget: 0,
        change: 0,
      })
      expect(byKey.get('app.auth.wechat')).toEqual({
        authEnable: 0,
        newUserSignup: 0,
        loginLimit: 20,
        loginTtl: 60,
      })
    })
  })
})

describe('20261219 refresh token 未撤销过期部分索引（真实 PG，事务回滚）', () => {
  const INDEX_NAME = 'idx_rt_active_expired'

  async function indexDef(name: string): Promise<string | null> {
    const rows = (await runner.query(
      `SELECT pg_get_indexdef(indexrelid) AS def
         FROM pg_index
        WHERE indexrelid = to_regclass($1)`,
      [`public.${name}`],
    )) as Array<{ def: string | null }>
    return rows[0]?.def ?? null
  }

  it('新库迁移后部分索引存在且只收 revoked=false；既有普通 idx_rt_expired 保留', async () => {
    await withTransaction(async () => {
      const def = await indexDef(INDEX_NAME)
      expect(def).not.toBeNull()
      expect(def).toContain('ON public.auth_refresh_token USING btree (expired_at)')
      expect(def).toContain('WHERE (revoked = false)')
      expect(await indexDef('idx_rt_expired')).not.toBeNull()
    })
  })

  it('down 删除 → down 幂等 → up 重建 → up 幂等；过期清理查询命中部分索引', async () => {
    await withTransaction(async () => {
      const migration = new RefreshTokenActiveExpiredIndex2026121900000()

      await migration.down(runner)
      expect(await indexDef(INDEX_NAME)).toBeNull()
      expect(await indexDef('idx_rt_expired')).not.toBeNull()
      await expect(migration.down(runner)).resolves.toBeUndefined()

      await migration.up(runner)
      await migration.up(runner)
      expect(await indexDef(INDEX_NAME)).toContain('WHERE (revoked = false)')

      // 与 refresh.repo.service 的过期清理 SQL 同形：revoked=false + expired_at<now() + ORDER BY expired_at。
      // 小样本表默认会选 seqscan，这里按事务局部关闭 seqscan 以验证索引本身可用。
      await runner.query('SET LOCAL enable_seqscan = off')
      const plan: unknown = await runner.query(
        `EXPLAIN (FORMAT JSON)
         SELECT id FROM auth_refresh_token
          WHERE revoked = false AND expired_at < now()
          ORDER BY expired_at
          LIMIT 1000`,
      )
      expect(JSON.stringify(plan)).toContain(INDEX_NAME)
    })
  })
})
