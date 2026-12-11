// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 低风险去重（2026-12-11 数据库审计的落地批次）。
 *
 * 1. **`auth_client_policy.realm` 派生化**：realm 由 `client_type` 唯一推导
 *    （contract `getRealmByClientType`，映射是唯一规则），列本身是冗余真源 ——
 *    drop `(realm, client_type)` 唯一约束与 `realm` 列，改为 `client_type` 单列唯一。
 *    四行初始配置原样保留（只删冗余列，不重播种）。
 * 2. **删除无使用点的索引**：`idx_sys_user_realm`（用户查询按 id / userName）、
 *    `idx_sys_role_realm`（被 `uq_sys_role_realm_name` 的 realm 前缀覆盖）、
 *    `idx_rt_session`（会话列表按 user_id 取行后在应用层过滤，刷新按 jti / 设备）。
 * 3. **补 CHECK 约束**：`sys_user` / `sys_role` / `sys_menu` / `auth_refresh_token` /
 *    `sys_log_auth` 的 `realm` 封闭为 `('admin', 'app')`；`auth_refresh_token` /
 *    `sys_log_auth` 的 `client_type` 封闭为四端。UP 先清脏值（当前设计应无），
 *    再以 DO 块幂等建约束（`ADD CONSTRAINT` 不支持 IF NOT EXISTS）。
 *
 * 兼容口径：`realm` 仍保留在 `auth_refresh_token`（会话快照）与 `sys_log_auth`
 * （审计快照）；三处 realm 真源（`sys_user` / `sys_role` / `sys_menu`）不动。
 * 应用层同步：策略读取按 `client_type` 查行、realm 用映射推导（AuthClientPolicyService）。
 *
 * UP 幂等（IF EXISTS / IF NOT EXISTS / DO 块），本地库可重复执行；DOWN 对称恢复。
 */
const REALM_CHECK = `realm IN ('admin', 'app')`
const CLIENT_TYPE_CHECK = `client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`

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
  // ── 1. auth_client_policy.realm 派生化 ────────────────────────────────────
  // 先删旧唯一约束（依赖 realm 列），再删列；列上的 ck_client_policy_realm
  // 会随列自动删除，这里显式 DROP 让意图可读、也让重跑更稳。
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS uq_client_policy_realm_client`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_realm`,
  `ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS realm`,
  // realm 由 client_type 推导 ⇒ 真正的最小唯一键就是 client_type 单列
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_client_type
     ON auth_client_policy (client_type)`,

  // ── 2. 删除无使用点的索引 ─────────────────────────────────────────────────
  `DROP INDEX IF EXISTS idx_sys_user_realm`,
  // 被 uq_sys_role_realm_name (realm, role_name) 的 realm 前缀覆盖
  `DROP INDEX IF EXISTS idx_sys_role_realm`,
  `DROP INDEX IF EXISTS idx_rt_session`,

  // ── 3. 清脏值（当前应无；防御历史手工写库） ───────────────────────────────
  `UPDATE sys_user SET realm = 'admin' WHERE realm NOT IN ('admin', 'app')`,
  `UPDATE sys_role SET realm = 'admin' WHERE realm NOT IN ('admin', 'app')`,
  `UPDATE sys_menu SET realm = 'admin' WHERE realm NOT IN ('admin', 'app')`,
  `UPDATE auth_refresh_token SET realm = 'admin' WHERE realm NOT IN ('admin', 'app')`,
  `UPDATE sys_log_auth SET realm = 'admin' WHERE realm NOT IN ('admin', 'app')`,
  `UPDATE auth_refresh_token
      SET client_type = 'admin-web'
    WHERE client_type NOT IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`,
  `UPDATE sys_log_auth
      SET client_type = 'admin-web'
    WHERE client_type NOT IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`,

  // ── 4. CHECK 约束（UP 幂等） ──────────────────────────────────────────────
  addCheckSql('sys_user', 'ck_sys_user_realm', REALM_CHECK),
  addCheckSql('sys_role', 'ck_sys_role_realm', REALM_CHECK),
  addCheckSql('sys_menu', 'ck_sys_menu_realm', REALM_CHECK),
  addCheckSql('auth_refresh_token', 'ck_rt_realm', REALM_CHECK),
  addCheckSql('auth_refresh_token', 'ck_rt_client_type', CLIENT_TYPE_CHECK),
  addCheckSql('sys_log_auth', 'ck_log_auth_realm', REALM_CHECK),
  addCheckSql('sys_log_auth', 'ck_log_auth_client_type', CLIENT_TYPE_CHECK),
]

const DOWN_SQL = [
  // ── 4. 回滚 CHECK（幂等：先删后加） ───────────────────────────────────────
  `ALTER TABLE sys_user DROP CONSTRAINT IF EXISTS ck_sys_user_realm`,
  `ALTER TABLE sys_role DROP CONSTRAINT IF EXISTS ck_sys_role_realm`,
  `ALTER TABLE sys_menu DROP CONSTRAINT IF EXISTS ck_sys_menu_realm`,
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_realm`,
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type`,
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_realm`,
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_client_type`,

  // ── 2. 恢复索引（与 179343 / 179344 / 179345 的 DDL 同形） ─────────────────
  `CREATE INDEX IF NOT EXISTS idx_sys_user_realm ON sys_user (realm)`,
  `CREATE INDEX IF NOT EXISTS idx_sys_role_realm ON sys_role (realm)`,
  `CREATE INDEX IF NOT EXISTS idx_rt_session
     ON auth_refresh_token (session_id)`,

  // ── 1. 恢复 auth_client_policy.realm ──────────────────────────────────────
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS uq_client_policy_realm_client`,
  `DROP INDEX IF EXISTS uq_client_policy_client_type`,
  `ALTER TABLE auth_client_policy ADD COLUMN IF NOT EXISTS realm varchar(16)`,
  // 由 client_type 回填（与 contract 映射同源：admin-web/admin-desktop → admin）
  `UPDATE auth_client_policy
      SET realm = CASE
        WHEN client_type IN ('admin-web', 'admin-desktop') THEN 'admin'
        ELSE 'app'
      END
    WHERE realm IS NULL OR realm NOT IN ('admin', 'app')`,
  `ALTER TABLE auth_client_policy ALTER COLUMN realm SET NOT NULL`,
  `ALTER TABLE auth_client_policy ADD CONSTRAINT uq_client_policy_realm_client
     UNIQUE (realm, client_type)`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_realm`,
  `ALTER TABLE auth_client_policy ADD CONSTRAINT ck_client_policy_realm
     CHECK (${REALM_CHECK})`,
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
