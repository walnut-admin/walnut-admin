import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { AuthClientPolicyRepositoryService, AuthClientPolicyService } from '@walnut-server/auth'
import { ClientType, getRealmByClientType, Realm } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * 179346（2026-12-11 数据库审计去重）的库级判据：
 *
 * - `auth_client_policy.realm` 列已删除，realm 由 `client_type` 推导；
 * - 唯一键是 `client_type` 单列（`uq_client_policy_client_type`），同 clientType 不能两行；
 * - 四端初始策略仍可读（经真实 Repository / Service 读，不是直接查列）；
 * - 新增的 CHECK 约束真实存在于五张表上。
 *
 * 迁移的 up / down / 重复 up 可逆性由 globalSetup 的 `runMigrations → undo 全部 →
 * 重跑` 覆盖（每个 integration run 都会走一遍）。
 */
describe('179346 auth schema dedup (on real PG)', () => {
  let app: INestApplication
  let pgDataSource: DataSource
  let policyRepo: AuthClientPolicyRepositoryService
  let policyService: AuthClientPolicyService

  beforeAll(async () => {
    app = await createIntegrationApp()
    pgDataSource = getWalnutPgAdminDataSource(app)
    policyRepo = app.get(AuthClientPolicyRepositoryService)
    policyService = app.get(AuthClientPolicyService)
  })

  afterAll(async () => {
    await app.close()
  })

  it('auth_client_policy 无 realm 列；唯一索引是 client_type 单列', async () => {
    const columns: Array<{ column_name: string }> = await pgDataSource.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'auth_client_policy'`,
    )
    expect(columns.map((column) => column.column_name)).not.toContain('realm')

    const indexes: Array<{ indexname: string; indexdef: string }> = await pgDataSource.query(
      'SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1',
      ['auth_client_policy'],
    )
    const names = indexes.map((index) => index.indexname)
    expect(names).toContain('uq_client_policy_client_type')
    expect(names).not.toContain('uq_client_policy_realm_client')

    const uniqueClientType = indexes.find(
      (index) => index.indexname === 'uq_client_policy_client_type',
    )
    expect(uniqueClientType?.indexdef).toMatch(/UNIQUE INDEX .*\(client_type\)/)
  })

  it('四端策略仍可读：repository 按端/按 realm 都能取到，realm 由映射推导', async () => {
    const all = await policyRepo.findAll()
    expect(new Set(all.map((row) => row.clientType))).toEqual(new Set(Object.values(ClientType)))

    for (const clientType of Object.values(ClientType)) {
      const policy = await policyService.resolveByClientType(clientType)
      expect(policy.realm).toBe(getRealmByClientType(clientType))
      // 迁移内置的四行都写了 absolute_ttl_seconds（admin 7 天 / app 30 天）
      expect(policy.absoluteTtlSeconds).toBe(
        policy.realm === Realm.ADMIN ? 7 * 24 * 60 * 60 : 30 * 24 * 60 * 60,
      )
    }

    const adminRows = await policyRepo.findByRealm(Realm.ADMIN)
    expect(new Set(adminRows.map((row) => row.clientType))).toEqual(
      new Set([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP]),
    )

    const appRows = await policyRepo.findByRealm(Realm.APP)
    expect(new Set(appRows.map((row) => row.clientType))).toEqual(
      new Set([ClientType.MINIAPP, ClientType.MOBILE_APP]),
    )
  })

  it('同 clientType 不能出现两行：重复插入撞 uq_client_policy_client_type', async () => {
    await expect(
      pgDataSource.query(
        `INSERT INTO auth_client_policy (client_type)
         SELECT client_type FROM auth_client_policy WHERE client_type = $1`,
        [ClientType.ADMIN_WEB],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'uq_client_policy_client_type' })
  })

  it('CHECK 约束已落到五张表', async () => {
    const constraints: Array<{ conname: string; conrelid: string }> = await pgDataSource.query(
      `SELECT conname, conrelid::regclass::text AS conrelid
         FROM pg_constraint
        WHERE conname IN (
          'ck_sys_user_realm', 'ck_sys_role_realm', 'ck_sys_menu_realm',
          'ck_rt_realm', 'ck_rt_client_type',
          'ck_log_auth_realm', 'ck_log_auth_client_type'
        )`,
    )
    const byTable = new Map(constraints.map((row) => [row.conname, row.conrelid]))

    expect(byTable.get('ck_sys_user_realm')).toBe('sys_user')
    expect(byTable.get('ck_sys_role_realm')).toBe('sys_role')
    expect(byTable.get('ck_sys_menu_realm')).toBe('sys_menu')
    expect(byTable.get('ck_rt_realm')).toBe('auth_refresh_token')
    expect(byTable.get('ck_rt_client_type')).toBe('auth_refresh_token')
    expect(byTable.get('ck_log_auth_realm')).toBe('sys_log_auth')
    expect(byTable.get('ck_log_auth_client_type')).toBe('sys_log_auth')

    // 实际拦脏值（审计表无 FK，插入失败即回滚，不落数据）
    await expect(
      pgDataSource.query(`INSERT INTO sys_log_auth (type, realm) VALUES ('opaque', 'adminn')`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_log_auth_realm' })

    await expect(
      pgDataSource.query(`INSERT INTO sys_log_auth (type, client_type) VALUES ('opaque', 'web')`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_log_auth_client_type' })
  })
})
