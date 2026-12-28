// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 统一账号—角色—权限模型收口（Round18，DDL-only）。
 * 1. sys_role 新增 is_super / is_read_only / require_mfa / is_protected（boolean NOT NULL；
 *    require_mfa 默认 true，其余默认 false）；种子角色取值由 seed 写入，不在迁移里回填数据。
 * 2. 全局唯一索引 IF NOT EXISTS：uq_role_name、uq_menu_name（非空）、uq_menu_permission（非空）、
 *    uq_client_policy_client_type；前三个由历史链拥有，本迁移只做最终保证。
 * 3. 最终 schema 只保留全局模型；旧库不提供原地升级，需备份后按新链重建 + seed 再导入业务数据。
 * UP 幂等；DOWN 只回收本迁移新增的列与 uq_menu_permission。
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

export class UnifyAccountAuthorization2026122700000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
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
