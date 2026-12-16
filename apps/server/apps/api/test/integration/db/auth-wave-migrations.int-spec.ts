import type { QueryRunner } from 'typeorm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { DataSource } from 'typeorm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AuthWechatMiniapp1793490000000 } from '../../../migrations/1793490000000-AuthWechatMiniapp'
import { PolicyCenter1793610000000 } from '../../../migrations/1793610000000-PolicyCenter'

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
