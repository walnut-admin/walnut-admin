import type { INestApplication } from '@nestjs/common'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { DataSource } from 'typeorm'
import { AuthClientPolicyRepositoryService, AuthClientPolicyService } from '@walnut-server/auth'
import { ClientType, getRealmByClientType, Realm } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AuthClientPolicyManagement1793500000000 } from '../../../migrations/1793500000000-AuthClientPolicyManagement'
import {
  createIntegrationApp,
  getWalnutPgAdminDataSource,
  getWalnutPgDataSource,
} from '../helpers/create-integration-app'

/**
 * 多端认证策略 schema 的库级判据（K7b / K7c 后的现役形态）：
 * `auth_client_policy.realm` 列存在（179355 恢复），realm 权威是账号 `sys_user.realm`（K7a）；
 * 唯一键是组合 `(realm, client_type)`（`uq_client_policy_realm_client_type`），同组合不能两行；
 * 策略行矩阵（admin / app 两域 × 现存客户端组合）经真实 Repository / Service 读取，不是直接查列；
 * K7c（179356）删除 `(admin, admin-mobile)`，启用 `(admin, miniapp)` / `(admin, mobile-app)`；
 * RT / 策略 CHECK 只接受四端，审计表保留 `admin-mobile` 历史值。
 * 迁移的 up / down / 重复 up 可逆性由 globalSetup 的 `runMigrations → undo 全部 → 重跑` 覆盖（每个 integration run 都会走一遍）。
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

  it('K7b：realm 列存在，唯一索引是 (realm, client_type)', async () => {
    const columns: Array<{ column_name: string; is_nullable: string }> = await pgDataSource.query(
      `SELECT column_name, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_client_policy'
            AND column_name = 'realm'`,
    )
    expect(columns).toEqual([{ column_name: 'realm', is_nullable: 'NO' }])

    const indexes: Array<{ indexname: string; indexdef: string }> = await pgDataSource.query(
      'SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1',
      ['auth_client_policy'],
    )
    const names = indexes.map((index) => index.indexname)
    expect(names).toContain('uq_client_policy_realm_client_type')
    expect(names).not.toContain('uq_client_policy_client_type')

    const uniqueRealmClient = indexes.find(
      (index) => index.indexname === 'uq_client_policy_realm_client_type',
    )
    expect(uniqueRealmClient?.indexdef).toMatch(/UNIQUE INDEX .*\(realm, client_type\)/)
  })

  it('K7b 行矩阵可读：repository 按 realm / (realm, clientType) 都能取到', async () => {
    const all = await policyRepo.findAll()
    expect(new Set(all.map((row) => `${row.realm}:${row.clientType}`))).toEqual(
      new Set([
        'admin:admin-web',
        'admin:admin-desktop',
        'admin:miniapp',
        'admin:mobile-app',
        'app:admin-web',
        'app:admin-desktop',
        'app:miniapp',
        'app:mobile-app',
      ]),
    )

    for (const [realm, clientType] of [
      [Realm.ADMIN, ClientType.ADMIN_WEB],
      [Realm.ADMIN, ClientType.MINIAPP],
      [Realm.APP, ClientType.MINIAPP],
    ] as const) {
      const policy = await policyService.resolve(realm, clientType)
      expect(policy.realm).toBe(realm)
      // 行内 TTL 是 NULL：按 env / 内置默认兜底
      expect(policy.absoluteTtlSeconds).toBeNull()
    }

    const adminRows = await policyRepo.findByRealm(Realm.ADMIN)
    expect(new Set(adminRows.map((row) => row.clientType))).toEqual(
      new Set([
        ClientType.ADMIN_WEB,
        ClientType.ADMIN_DESKTOP,
        ClientType.MINIAPP,
        ClientType.MOBILE_APP,
      ]),
    )

    const appRows = await policyRepo.findByRealm(Realm.APP)
    expect(new Set(appRows.map((row) => row.clientType))).toEqual(
      new Set([
        ClientType.ADMIN_WEB,
        ClientType.ADMIN_DESKTOP,
        ClientType.MINIAPP,
        ClientType.MOBILE_APP,
      ]),
    )
  })

  it('同一 (realm, clientType) 不能出现两行：重复插入撞新唯一索引', async () => {
    await expect(
      pgDataSource.query(
        `INSERT INTO auth_client_policy (realm, client_type)
         SELECT realm, client_type FROM auth_client_policy
          WHERE realm = 'admin' AND client_type = $1`,
        [ClientType.ADMIN_WEB],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'uq_client_policy_realm_client_type' })
  })

  it('k7c：admin-mobile 策略行已删除，admin native 行已启用（其余配置列仍 NULL）', async () => {
    const removed: Array<Record<string, unknown>> = await pgDataSource.query(
      `SELECT realm, client_type FROM auth_client_policy WHERE client_type = 'admin-mobile'`,
    )
    expect(removed).toEqual([])

    const rows: Array<Record<string, unknown>> = await pgDataSource.query(
      `SELECT realm, client_type, status,
              allow_concurrent, share_token, max_sessions, on_new_login, replace_scope,
              absolute_ttl_seconds, require_device, require_sign, require_cap, require_mfa
         FROM auth_client_policy
        WHERE realm = 'admin' AND client_type IN ('miniapp', 'mobile-app')
        ORDER BY client_type`,
    )

    expect(
      rows.map((row) => `${String(row.realm)}:${String(row.client_type)}:${String(row.status)}`),
    ).toEqual(['admin:miniapp:true', 'admin:mobile-app:true'])

    for (const row of rows) {
      for (const column of [
        'allow_concurrent',
        'share_token',
        'max_sessions',
        'on_new_login',
        'replace_scope',
        'absolute_ttl_seconds',
        'require_device',
        'require_sign',
        'require_cap',
        'require_mfa',
      ]) {
        expect(row[column], `${String(row.client_type)}.${column}`).toBeNull()
      }
    }
  })

  it('CHECK 约束已落到五张表：RT / 策略只接受四端，审计保留 admin-mobile 历史值', async () => {
    const constraints: Array<{ conname: string; conrelid: string; def: string }> =
      await pgDataSource.query(
        `SELECT conname, conrelid::regclass::text AS conrelid,
                pg_get_constraintdef(oid) AS def
           FROM pg_constraint
          WHERE conname IN (
            'ck_sys_user_realm', 'ck_sys_role_realm', 'ck_sys_menu_realm',
            'ck_rt_realm', 'ck_rt_client_type',
            'ck_log_auth_realm', 'ck_log_auth_client_type',
            'ck_client_policy_client_type', 'ck_client_policy_realm'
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
    expect(byTable.get('ck_client_policy_client_type')).toBe('auth_client_policy')
    expect(byTable.get('ck_client_policy_realm')).toBe('auth_client_policy')

    // K7c：RT / 策略 CHECK 收窄到四端；审计表保留历史值（不可变）
    for (const name of ['ck_rt_client_type', 'ck_client_policy_client_type']) {
      const constraint = constraints.find((row) => row.conname === name)
      expect(constraint?.def, `${name} 仍含 admin-mobile`).not.toContain("'admin-mobile'")
      expect(constraint?.def, `${name} 缺少 miniapp`).toContain("'miniapp'")
    }

    const logConstraint = constraints.find((row) => row.conname === 'ck_log_auth_client_type')
    expect(logConstraint?.def, '审计 CHECK 必须保留 admin-mobile 历史值').toContain(
      "'admin-mobile'",
    )

    // 实际拦脏值（审计表无 FK，插入失败即回滚，不落数据）
    await expect(
      pgDataSource.query(`INSERT INTO sys_log_auth (type, realm) VALUES ('opaque', 'adminn')`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_log_auth_realm' })

    await expect(
      pgDataSource.query(`INSERT INTO sys_log_auth (type, client_type) VALUES ('opaque', 'web')`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_log_auth_client_type' })
  })

  describe('179350 策略管理面 schema', () => {
    /**
     * 集成库是本轮所有 spec 共享的：其他 spec 会把「恢复基线」写成显式默认值
     * （例如 share_token=false），或重放 179344/179347 改变行形态。本 spec 的
     * 「归一为 NULL」断言不能依赖库的初始状态 —— 先把五行还原成 179350 之前的
     * 形态（逐字段默认值），再重放 179350 的 up，让断言验证迁移本身且与执行顺序无关
     * （重放本身就是「up 幂等」验收项）。
     */
    beforeAll(async () => {
      for (const clientType of Object.values(ClientType)) {
        await pgDataSource.query(
          `INSERT INTO auth_client_policy
             (realm, client_type, allow_concurrent, share_token, max_sessions, on_new_login,
              replace_scope, absolute_ttl_seconds, require_device, require_sign,
              require_cap, require_mfa, status, version)
           VALUES ($1, $2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, 1)
           ON CONFLICT (realm, client_type) DO NOTHING`,
          [getRealmByClientType(clientType), clientType],
        )
      }

      await pgDataSource.query(`
        UPDATE auth_client_policy
           SET allow_concurrent = true,
               share_token = false,
               max_sessions = 5,
               on_new_login = 'reject',
               replace_scope = 'same_client',
               absolute_ttl_seconds = NULL,
               require_device = true,
               require_sign = true,
               require_cap = (client_type = 'admin-web'),
               require_mfa = false,
               allowed_login_channels = NULL,
               require_mfa_setup = NULL,
               status = true
         WHERE NOT (realm = 'app' AND client_type IN ('admin-web', 'admin-desktop'))`)

      const migrationRunner = pgDataSource.createQueryRunner()
      await migrationRunner.connect()
      try {
        await new AuthClientPolicyManagement1793500000000().up(migrationRunner)
      } finally {
        await migrationRunner.release()
      }

      // 179349（并行小程序微信批次）只服务 app realm：归一不覆盖非默认值。
      // 必须带 realm 过滤，否则会把 (admin, miniapp) 也改成 replace（K7c admin 行应保持 NULL）。
      await pgDataSource.query(
        `UPDATE auth_client_policy
            SET on_new_login = 'replace'
          WHERE realm = 'app' AND client_type = 'miniapp'`,
      )
    })

    afterAll(async () => {
      // 本 describe 会把八行改成显式值并重放 179350；结束时恢复 K7c 八行基线（占位行停用），
      // 避免污染后续 integration / api spec（配置列回 NULL，只留 app×miniapp=replace）。
      await pgDataSource.query(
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
                status = CASE
                  WHEN realm = 'app' AND client_type IN ('admin-web', 'admin-desktop') THEN false
                  ELSE true
                END,
                updated_at = now()`,
      )
      await pgDataSource.query(
        `UPDATE auth_client_policy
            SET on_new_login = 'replace'
          WHERE realm = 'app' AND client_type = 'miniapp'`,
      )
      policyService.invalidate()
    })

    it('version 列存在、NOT NULL、默认 1', async () => {
      const rows: Array<{
        column_name: string
        is_nullable: string
        column_default: string | null
      }> = await pgDataSource.query(
        `SELECT column_name, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_client_policy'
            AND column_name = 'version'`,
      )

      expect(rows).toEqual([{ column_name: 'version', is_nullable: 'NO', column_default: '1' }])
    })

    it('配置列全部可空；status / client_type 仍 NOT NULL', async () => {
      const rows: Array<{ column_name: string; is_nullable: string }> = await pgDataSource.query(
        `SELECT column_name, is_nullable
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_client_policy'`,
      )
      const nullable = new Map(rows.map((row) => [row.column_name, row.is_nullable]))

      for (const column of [
        'allow_concurrent',
        'share_token',
        'max_sessions',
        'on_new_login',
        'replace_scope',
        'absolute_ttl_seconds',
        'require_device',
        'require_sign',
        'require_cap',
        'require_mfa',
        'allowed_login_channels',
        'require_mfa_setup',
      ]) {
        expect(nullable.get(column), column).toBe('YES')
      }

      expect(nullable.get('status')).toBe('NO')
      expect(nullable.get('client_type')).toBe('NO')
      expect(nullable.get('realm')).toBe('NO')
      expect(nullable.get('version')).toBe('NO')
    })

    it('新增 CHECK 已落库且能拦非正值', async () => {
      const rows: Array<{ conname: string }> = await pgDataSource.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'auth_client_policy'::regclass
            AND conname IN (
              'ck_client_policy_max_sessions_positive',
              'ck_client_policy_absolute_ttl_positive',
              'ck_client_policy_version_positive'
            )`,
      )
      expect(rows.map((row) => row.conname).sort()).toEqual([
        'ck_client_policy_absolute_ttl_positive',
        'ck_client_policy_max_sessions_positive',
        'ck_client_policy_version_positive',
      ])

      // 179344 已有等价约束 ck_client_policy_max_sessions；PG 报哪个名字取决于检查顺序。
      let maxSessionsFailure: { code?: string; constraint?: string } | undefined

      try {
        await pgDataSource.query(
          `UPDATE auth_client_policy SET max_sessions = 0 WHERE client_type = 'admin-web'`,
        )
      } catch (error) {
        maxSessionsFailure = error as { code?: string; constraint?: string }
      }

      expect(maxSessionsFailure?.code).toBe('23514')
      expect(String(maxSessionsFailure?.constraint)).toMatch(/^ck_client_policy_max_sessions/)

      await expect(
        pgDataSource.query(
          `UPDATE auth_client_policy SET absolute_ttl_seconds = -1 WHERE client_type = 'admin-web'`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'ck_client_policy_absolute_ttl_positive',
      })
    })

    it('行矩阵保留（八行），配置列全部 NULL（继承）；app×Web 占位行停用', async () => {
      const rows: Array<Record<string, unknown>> = await pgDataSource.query(
        `SELECT realm, client_type, status, version,
                allow_concurrent, share_token, max_sessions, on_new_login, replace_scope,
                absolute_ttl_seconds, require_device, require_sign, require_cap, require_mfa,
                allowed_login_channels, require_mfa_setup
           FROM auth_client_policy ORDER BY realm, client_type`,
      )

      expect(rows.map((row) => `${String(row.realm)}:${String(row.client_type)}`)).toEqual([
        'admin:admin-desktop',
        'admin:admin-web',
        'admin:miniapp',
        'admin:mobile-app',
        'app:admin-desktop',
        'app:admin-web',
        'app:miniapp',
        'app:mobile-app',
      ])

      for (const row of rows) {
        const isP0Placeholder =
          row.realm === Realm.APP &&
          (row.client_type === 'admin-web' || row.client_type === 'admin-desktop')
        expect(row.status, `${String(row.realm)}:${String(row.client_type)}.status`).toBe(
          !isP0Placeholder,
        )
        expect(Number(row.version)).toBeGreaterThanOrEqual(1)

        // 179349（小程序微信）只把 app realm 的 miniapp 配成 replace；
        // admin×miniapp 是 K7c 新启用行，179350 归一后保持 NULL。
        const allowedExplicit: Record<string, unknown> =
          row.realm === Realm.APP && row.client_type === 'miniapp'
            ? { on_new_login: 'replace' }
            : {}

        for (const column of [
          'allow_concurrent',
          'share_token',
          'max_sessions',
          'on_new_login',
          'replace_scope',
          'absolute_ttl_seconds',
          'require_device',
          'require_sign',
          'require_cap',
          'require_mfa',
          'allowed_login_channels',
          'require_mfa_setup',
        ]) {
          const expected = allowedExplicit[column] ?? null
          expect(row[column], `${String(row.realm)}:${String(row.client_type)}.${column}`).toEqual(
            expected,
          )
        }
      }
    })

    it('有效值按 (realm, clientType) 解析：admin native 的 MFA floor 生效', async () => {
      const rows: Array<{
        realm: IWalnutAdminRealm
        client_type: IWalnutAdminClientType
      }> = await pgDataSource.query(
        `SELECT DISTINCT realm, client_type FROM auth_client_policy ORDER BY realm, client_type`,
      )

      for (const { realm, client_type: clientType } of rows) {
        const resolved = await policyService.resolveWithSources(realm, clientType)

        const isAppMiniapp = realm === Realm.APP && clientType === ClientType.MINIAPP
        const isAdminNative =
          realm === Realm.ADMIN &&
          (clientType === ClientType.MINIAPP || clientType === ClientType.MOBILE_APP)
        const isP0Placeholder =
          realm === Realm.APP &&
          (clientType === ClientType.ADMIN_WEB || clientType === ClientType.ADMIN_DESKTOP)

        expect(resolved.policy).toMatchObject({
          clientType,
          realm,
          maxSessions: 5,
          onNewLogin: isAppMiniapp ? 'replace' : 'reject',
          requireCap: clientType === ClientType.ADMIN_WEB,
          requireMfa: isAdminNative,
          requireMfaSetup: realm === Realm.ADMIN,
          status: !isP0Placeholder,
        })
        expect(resolved.sources.maxSessions).toBe('default')
        expect(resolved.sources.onNewLogin).toBe(isAppMiniapp ? 'row' : 'default')
        expect(resolved.sources.status).toBe('row')
        expect(resolved.version).toBeGreaterThanOrEqual(1)
        expect(resolved.updatedAt).toBeInstanceOf(Date)
      }
    })

    it('walnut_app 匿名读策略表成功（登录链在 ALS 之外读策略；策略表必须 RLS 豁免）', async () => {
      const appDataSource = getWalnutPgDataSource(app)
      const [row] = await appDataSource.query<Array<{ count: string }>>(
        'SELECT count(*)::text AS count FROM auth_client_policy',
      )
      expect(Number(row?.count ?? 0)).toBeGreaterThan(0)
    })
  })
})
