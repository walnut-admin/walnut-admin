// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 认证 schema 收口（179344 / 179345 的收尾）：清脏值 + 删无使用点索引 + 补 `client_type` CHECK。
 *
 * - 删除 `idx_rt_session`（无使用点；会话按 user_id / jti / 设备查）。
 * - `auth_refresh_token` / `sys_log_auth` 的 `client_type` 防御性清脏值（历史手工写库），
 *   再幂等建值域 CHECK；`auth_client_policy` 的值域 CHECK 在 179344 建表时已就位。
 * - 全局唯一键保持 `uq_role_name` / `uq_menu_name` / `uq_client_policy_client_type`，
 *   本迁移不引入按客户端拆分的唯一键。
 * UP 幂等；DOWN 对称恢复 CHECK 与 `idx_rt_session`（数据清理不回滚）。
 */
const CLIENT_TYPE_CHECK = `client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')`

/**
 * 幂等建 CHECK：`ALTER TABLE ... ADD CONSTRAINT` 没有 IF NOT EXISTS。
 * 约束名在单库内唯一，用 conrelid 限定到目标表，避免同名约束（理论上不该有）误判。
 */
function addCheckSql(table: string, name: string, expression: string): string {
  return `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = '${name}' AND conrelid = '${table}'::regclass
  ) THEN
    ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${expression});
  END IF;
END $$`
}

const UP_SQL = [
  // ── 1. 删除无使用点的索引 ─────────────────────────────────────────────────
  `DROP INDEX IF EXISTS idx_rt_session`,

  // ── 2. 清脏值（当前应无；防御历史手工写库） ───────────────────────────────
  `UPDATE auth_refresh_token
      SET client_type = 'admin-web'
    WHERE client_type NOT IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')`,
  `UPDATE sys_log_auth
      SET client_type = 'admin-web'
    WHERE client_type NOT IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')`,

  // ── 3. CHECK 约束（UP 幂等） ──────────────────────────────────────────────
  addCheckSql('auth_refresh_token', 'ck_rt_client_type', CLIENT_TYPE_CHECK),
  addCheckSql('sys_log_auth', 'ck_log_auth_client_type', CLIENT_TYPE_CHECK),
]

const DOWN_SQL = [
  // ── 回滚 CHECK（幂等：先删后加） ─────────────────────────────────────────
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type`,
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_client_type`,

  // ── 恢复索引（与 179343 的 DDL 同形） ────────────────────────────────────
  `CREATE INDEX IF NOT EXISTS idx_rt_session
     ON auth_refresh_token (session_id)`,
]

export class AuthSchemaDedup1793460000000 implements MigrationInterface {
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
