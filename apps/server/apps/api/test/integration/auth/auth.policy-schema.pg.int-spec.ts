import type { INestApplication } from '@nestjs/common'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { DataSource } from 'typeorm'
import { AuthClientPolicyRepositoryService, AuthClientPolicyService } from '@walnut-server/auth'
import { ClientType, ClientTypeList } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AuthClientPolicyManagement1793500000000 } from '../../../migrations/1793500000000-AuthClientPolicyManagement'
import {
  createIntegrationApp,
  getWalnutPgAdminDataSource,
  getWalnutPgDataSource,
} from '../helpers/create-integration-app'

/**
 * 多端认证策略 schema 的库级判据（全局单维模型）：
 * `auth_client_policy` 只按 `client_type` 单维唯一（`uq_client_policy_client_type`），
 * 不再有账号维度列；四端矩阵经真实 Repository / Service 读取，不是直接查列；
 * 179356 删除 `admin-mobile`，启用 miniapp / mobile-app；RT / 策略 CHECK 只接受四端，
 * 审计表保留 `admin-mobile` 历史值。
 * 迁移的 up / down / 重复 up 可逆性由 globalSetup 的 `runMigrations → undo 全部 → 重跑` 覆盖。
 */

const EXPECTED_POLICY_COLUMNS = [
  'id',
  'client_type',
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
  'status',
  'version',
  'created_at',
  'updated_at',
].sort()

const EXPECTED_RESOLVED_POLICY_KEYS = [
  'clientType',
  'allowConcurrent',
  'shareToken',
  'maxSessions',
  'onNewLogin',
  'replaceScope',
  'absoluteTtlSeconds',
  'allowedLoginChannels',
  'requireDevice',
  'requireSign',
  'requireCap',
  'requireMfa',
  'requireMfaSetup',
  'status',
].sort()

describe('auth_client_policy schema（全局单维，真实 PG）', () => {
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

  it('列集合精确收口，唯一索引是单列 client_type', async () => {
    const columns: Array<{ column_name: string; is_nullable: string }> = await pgDataSource.query(
      `SELECT column_name, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'auth_client_policy'`,
    )
    expect(columns.map((column) => column.column_name).sort()).toEqual(EXPECTED_POLICY_COLUMNS)
    expect(
      columns.find((column) => column.column_name === 'client_type')?.is_nullable,
      'client_type 必须 NOT NULL',
    ).toBe('NO')

    const indexes: Array<{ indexname: string; indexdef: string }> = await pgDataSource.query(
      'SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1',
      ['auth_client_policy'],
    )
    const names = indexes.map((index) => index.indexname)
    expect(names).toContain('uq_client_policy_client_type')
    const uniqueClientType = indexes.find(
      (index) => index.indexname === 'uq_client_policy_client_type',
    )
    expect(uniqueClientType?.indexdef).toMatch(/UNIQUE INDEX .*\(client_type\)/)
  })

  it('行矩阵可读：repository 按 clientType 单维能取到四端，resolved policy 形状精确', async () => {
    const all = await policyRepo.findAll()
    expect(new Set(all.map((row) => row.clientType))).toEqual(
      new Set([
        ClientType.ADMIN_WEB,
        ClientType.ADMIN_DESKTOP,
        ClientType.MINIAPP,
        ClientType.MOBILE_APP,
      ]),
    )
    expect(all).toHaveLength(4)

    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ] as const) {
      const row = await policyRepo.findByClientType(clientType)
      expect(row?.clientType).toBe(clientType)

      const policy = await policyService.resolve(clientType)
      expect(policy.clientType).toBe(clientType)
      // 行内 TTL 是 NULL：按内置默认兜底
      expect(policy.absoluteTtlSeconds).toBeNull()
      // 形状精确收口：多出账号维度字段会在这里红
      expect(Object.keys(policy).sort()).toEqual(EXPECTED_RESOLVED_POLICY_KEYS)
    }
  })

  it('同一 clientType 不能出现两行：重复插入撞唯一索引 uq_client_policy_client_type', async () => {
    await expect(
      pgDataSource.query(
        `INSERT INTO auth_client_policy (client_type)
         SELECT client_type FROM auth_client_policy
          WHERE client_type = $1`,
        [ClientType.ADMIN_WEB],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'uq_client_policy_client_type' })
  })

  it('admin-mobile 策略行已删除，miniapp / mobile-app 启用；配置列只留 miniapp on_new_login=replace', async () => {
    const removed: Array<Record<string, unknown>> = await pgDataSource.query(
      `SELECT client_type FROM auth_client_policy WHERE client_type = 'admin-mobile'`,
    )
    expect(removed).toEqual([])

    const rows: Array<Record<string, unknown>> = await pgDataSource.query(
      `SELECT client_type, status,
              allow_concurrent, share_token, max_sessions, on_new_login, replace_scope,
              absolute_ttl_seconds, require_device, require_sign, require_cap, require_mfa,
              allowed_login_channels, require_mfa_setup
         FROM auth_client_policy
        WHERE client_type IN ('miniapp', 'mobile-app')
        ORDER BY client_type`,
    )

    expect(rows.map((row) => `${String(row.client_type)}:${String(row.status)}`)).toEqual([
      'miniapp:true',
      'mobile-app:true',
    ])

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
        'allowed_login_channels',
        'require_mfa_setup',
      ]) {
        const expected =
          row.client_type === 'miniapp' && column === 'on_new_login' ? 'replace' : null
        expect(row[column], `${String(row.client_type)}.${column}`).toBe(expected)
      }
    }
  })

  it('CHECK 约束：RT / 策略只接受四端，审计保留 admin-mobile 历史值', async () => {
    const constraints: Array<{ conname: string; conrelid: string; def: string }> =
      await pgDataSource.query(
        `SELECT conname, conrelid::regclass::text AS conrelid,
                pg_get_constraintdef(oid) AS def
           FROM pg_constraint
          WHERE conname IN (
            'ck_rt_client_type', 'ck_log_auth_client_type', 'ck_client_policy_client_type'
          )`,
      )
    const byName = new Map(constraints.map((row) => [row.conname, row]))

    expect(byName.get('ck_rt_client_type')?.conrelid).toBe('auth_refresh_token')
    expect(byName.get('ck_client_policy_client_type')?.conrelid).toBe('auth_client_policy')
    expect(byName.get('ck_log_auth_client_type')?.conrelid).toBe('sys_log_auth')

    // RT / 策略 CHECK 收窄到四端；审计表保留历史值（不可变）
    for (const name of ['ck_rt_client_type', 'ck_client_policy_client_type']) {
      const constraint = byName.get(name)
      expect(constraint?.def, `${name} 仍含 admin-mobile`).not.toContain("'admin-mobile'")
      expect(constraint?.def, `${name} 缺少 miniapp`).toContain("'miniapp'")
    }

    const logConstraint = byName.get('ck_log_auth_client_type')
    expect(logConstraint?.def, '审计 CHECK 必须保留 admin-mobile 历史值').toContain(
      "'admin-mobile'",
    )

    // 实际拦脏值：审计表 CHECK（无 FK，插入失败即回滚，不落数据）
    await expect(
      pgDataSource.query(`INSERT INTO sys_log_auth (type, client_type) VALUES ('opaque', 'web')`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_log_auth_client_type' })

    // 策略表 CHECK：非法 client_type 不能写入
    await expect(
      pgDataSource.query(
        `UPDATE auth_client_policy SET client_type = 'web' WHERE client_type = 'admin-web'`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_client_policy_client_type' })
  })

  describe('179350 策略管理面 schema', () => {
    /**
     * 集成库是本轮所有 spec 共享的：其他 spec 会把「恢复基线」写成显式默认值
     * （例如 share_token=false），或重放 179344/179347 改变行形态。本 spec 的
     * 「归一为 NULL」断言不能依赖库的初始状态 —— 先把四行还原成 179350 之前的
     * 形态（逐字段默认值），再重放 179350 的 up，让断言验证迁移本身且与执行顺序无关
     * （重放本身就是「up 幂等」验收项）。
     */
    beforeAll(async () => {
      for (const clientType of ClientTypeList) {
        await pgDataSource.query(
          `INSERT INTO auth_client_policy (client_type, status, version)
           VALUES ($1, true, 1)
           ON CONFLICT (client_type) DO NOTHING`,
          [clientType],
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
               status = true`)

      const migrationRunner = pgDataSource.createQueryRunner()
      await migrationRunner.connect()
      try {
        await new AuthClientPolicyManagement1793500000000().up(migrationRunner)
      } finally {
        await migrationRunner.release()
      }

      // 179349（并行小程序微信批次）：miniapp 的 on_new_login 显式 replace。
      await pgDataSource.query(
        `UPDATE auth_client_policy
            SET on_new_login = 'replace'
          WHERE client_type = 'miniapp'`,
      )
    })

    afterAll(async () => {
      // 本 describe 会把四行改成显式值并重放 179350；结束时恢复当前四行基线（全部启用），
      // 避免污染后续 integration / api spec（配置列回 NULL，只留 miniapp=replace）。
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
                status = true,
                updated_at = now()`,
      )
      await pgDataSource.query(
        `UPDATE auth_client_policy
            SET on_new_login = 'replace'
          WHERE client_type = 'miniapp'`,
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

    it('行矩阵保留（四行），配置列全部 NULL（继承），仅 miniapp on_new_login=replace', async () => {
      const rows: Array<Record<string, unknown>> = await pgDataSource.query(
        `SELECT client_type, status, version,
                allow_concurrent, share_token, max_sessions, on_new_login, replace_scope,
                absolute_ttl_seconds, require_device, require_sign, require_cap, require_mfa,
                allowed_login_channels, require_mfa_setup
           FROM auth_client_policy ORDER BY client_type`,
      )

      expect(rows.map((row) => String(row.client_type))).toEqual([
        'admin-desktop',
        'admin-web',
        'miniapp',
        'mobile-app',
      ])

      for (const row of rows) {
        expect(row.status, `${String(row.client_type)}.status`).toBe(true)
        expect(Number(row.version)).toBeGreaterThanOrEqual(1)

        const allowedExplicit: Record<string, unknown> =
          row.client_type === 'miniapp' ? { on_new_login: 'replace' } : {}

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
          expect(row[column], `${String(row.client_type)}.${column}`).toEqual(expected)
        }
      }
    })

    it('有效值按 clientType 单维解析：四端默认 device/sign/cap=true、MFA 不强制', async () => {
      const rows: Array<{ client_type: IWalnutAdminClientType }> = await pgDataSource.query(
        `SELECT DISTINCT client_type FROM auth_client_policy ORDER BY client_type`,
      )

      for (const { client_type: clientType } of rows) {
        const resolved = await policyService.resolveWithSources(clientType)

        expect(resolved.policy).toMatchObject({
          clientType,
          maxSessions: 5,
          // 默认同端新设备登录替换旧会话（miniapp 行显式 replace，其余 NULL 继承默认 replace）
          onNewLogin: 'replace',
          // 四端都走标准 CAP（miniapp 经 WXWebAssembly 适配 cap-wx）
          requireCap: true,
          requireDevice: true,
          requireSign: true,
          requireMfa: false,
          requireMfaSetup: false,
          status: true,
        })
        expect(resolved.sources.maxSessions).toBe('default')
        expect(resolved.sources.onNewLogin).toBe(
          clientType === ClientType.MINIAPP ? 'row' : 'default',
        )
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
