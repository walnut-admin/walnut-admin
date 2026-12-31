// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 统一账号—角色—权限模型收口（Round18，DDL-only）。
 * sys_role 增四个显式安全列；按最终口径建全局唯一索引；种子角色取值由 seed 写入。
 * legacy realm 库上整体 no-op，交给紧随其后的 `ConvergeLegacyRealm2026122800000` 完整收敛；
 * 否则会先撞旧 seed 允许的跨 realm 重名/重复权限。UP 幂等，DOWN 只回收本迁移的新增对象。
 * 映射与回滚边界：apps/docs/src/zh-CN/content/backend/postgresql.md。
 */

const ROLE_FLAG_SQL = [
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS is_super boolean NOT NULL DEFAULT false`,
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS is_read_only boolean NOT NULL DEFAULT false`,
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS require_mfa boolean NOT NULL DEFAULT true`,
  `ALTER TABLE sys_role ADD COLUMN IF NOT EXISTS is_protected boolean NOT NULL DEFAULT false`,
]

const UP_SQL = [
  ...ROLE_FLAG_SQL,

  // 全局唯一：角色名 / 菜单名 / 权限码 / 客户端类型各只允许一行
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_role_name ON sys_role (role_name)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_name ON sys_menu (name) WHERE "name" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_permission
     ON sys_menu (permission) WHERE "permission" IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_client_type
     ON auth_client_policy (client_type)`,
]

const DOWN_SQL = [
  `DROP INDEX IF EXISTS uq_menu_permission`,
  `ALTER TABLE sys_role DROP COLUMN IF EXISTS is_protected`,
  `ALTER TABLE sys_role DROP COLUMN IF EXISTS require_mfa`,
  `ALTER TABLE sys_role DROP COLUMN IF EXISTS is_read_only`,
  `ALTER TABLE sys_role DROP COLUMN IF EXISTS is_super`,
]

/**
 * v0.4.2 旧链的最后形态带 realm 列/索引；最终新链从未创建这些对象。
 * 六张表必须全部有 realm 列才视为完整 legacy；部分存在直接报错，不能静默误判或迁移到一半。
 */
const LEGACY_REALM_TABLES = [
  'sys_user',
  'sys_role',
  'sys_menu',
  'sys_log_auth',
  'auth_refresh_token',
  'auth_client_policy',
] as const

const LEGACY_REALM_SQL = `
  SELECT COALESCE(json_agg(table_name::text ORDER BY table_name), '[]'::json) AS present
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND column_name = 'realm'
     AND table_name IN (
       'sys_user',
       'sys_role',
       'sys_menu',
       'sys_log_auth',
       'auth_refresh_token',
       'auth_client_policy'
     )
`

function incompleteLegacyMessage(present: readonly string[]): string {
  const missing = LEGACY_REALM_TABLES.filter((table) => !present.includes(table))
  return (
    `incomplete legacy realm schema: realm columns present on [${present.join(', ')}], ` +
    `missing on [${missing.join(', ')}]. v0.4.5 requires all six v0.4.2 realm columns; restore ` +
    'the full v0.4.2 backup or repair the schema before retrying.'
  )
}

export class UnifyAccountAuthorization2026122700000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const [state] = (await queryRunner.query(LEGACY_REALM_SQL)) as Array<{ present: string[] }>
    const present = state?.present ?? []
    if (present.length === LEGACY_REALM_TABLES.length) {
      // v0.4.2 旧链账本中已有本迁移之前的 35 个同类迁移（另有一个已删除的旧 179355），
      // TypeORM 不会重跑被重写的历史迁移，因此不能在这里直接建全局唯一索引。
      // 本迁移仍由 TypeORM 记为已执行；#38 负责完整收敛，失败后重试 #38 即可。
      return
    }
    if (present.length > 0) {
      throw new Error(`[UnifyAccountAuthorization] ${incompleteLegacyMessage(present)}`)
    }

    for (const sql of UP_SQL) {
      await queryRunner.query(sql)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of DOWN_SQL) {
      await queryRunner.query(sql)
    }
  }
}
