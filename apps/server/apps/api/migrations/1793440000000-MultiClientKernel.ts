// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 多端内核表结构：realm / clientType / 绝对上限 / 端级策略。
 *
 * 1. `sys_user` / `sys_role` / `sys_menu` 加 `realm`（默认 admin）；角色唯一键改为
 *    `(realm, role_name)`，同角色名可跨账号域并存。
 * 2. `auth_refresh_token.client_type` + `absolute_expires_at`（旧行回填 `expired_at`，
 *    不提前杀会话）；`auth_client_policy` 表 + 四条内置行提供端级策略落点。
 * 兼容：列均带 DEFAULT 或可空，滚动升级窗口内旧代码插入不受影响；UP 幂等。
 */
const UP_SQL = [
  // ── 1. realm ────────────────────────────────────────────────────────────────
  `ALTER TABLE sys_user
     ADD COLUMN IF NOT EXISTS realm varchar(16) NOT NULL DEFAULT 'admin'`,
  `CREATE INDEX IF NOT EXISTS idx_sys_user_realm ON sys_user (realm)`,

  `ALTER TABLE sys_role
     ADD COLUMN IF NOT EXISTS realm varchar(16) NOT NULL DEFAULT 'admin'`,
  // 旧唯一索引只约束 role_name；新口径是「realm 内唯一」
  `DROP INDEX IF EXISTS uq_role_name`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_sys_role_realm_name ON sys_role (realm, role_name)`,

  `ALTER TABLE sys_menu
     ADD COLUMN IF NOT EXISTS realm varchar(16) NOT NULL DEFAULT 'admin'`,
  `CREATE INDEX IF NOT EXISTS idx_sys_menu_realm ON sys_menu (realm)`,

  // ── 1.5 登录审计的端维度 ────────────────────────────────────────────────────
  `ALTER TABLE sys_log_auth
     ADD COLUMN IF NOT EXISTS client_type varchar(24) NOT NULL DEFAULT 'admin-web'`,
  `ALTER TABLE sys_log_auth
     ADD COLUMN IF NOT EXISTS realm varchar(16) NOT NULL DEFAULT 'admin'`,

  // ── 2. RT 端类型 / 账号域 ──────────────────────────────────────────────────
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS client_type varchar(24) NOT NULL DEFAULT 'admin-web'`,
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS realm varchar(16) NOT NULL DEFAULT 'admin'`,
  // ── 3. 绝对上限 ─────────────────────────────────────────────────────────────
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS absolute_expires_at timestamptz`,
  // 存量行：绝对上限 = 当前滑动过期时间（不提前杀会话，也不凭空延长）
  `UPDATE auth_refresh_token
      SET absolute_expires_at = expired_at
    WHERE absolute_expires_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_rt_client_session
     ON auth_refresh_token (client_type, session_id)`,

  // ── 4. 端级策略 ─────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS auth_client_policy (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     realm varchar(16) NOT NULL,
     client_type varchar(24) NOT NULL,
     allow_concurrent boolean NOT NULL DEFAULT true,
     share_token boolean NOT NULL DEFAULT false,
     max_sessions integer NOT NULL DEFAULT 5,
     on_new_login varchar(16) NOT NULL DEFAULT 'reject'
       CONSTRAINT ck_client_policy_on_new_login CHECK (on_new_login IN ('reject', 'replace', 'allow')),
     replace_scope varchar(16) NOT NULL DEFAULT 'same_client'
       CONSTRAINT ck_client_policy_replace_scope CHECK (replace_scope IN ('same_client', 'all_clients')),
     absolute_ttl_seconds integer,
     require_device boolean NOT NULL DEFAULT true,
     require_sign boolean NOT NULL DEFAULT true,
     require_cap boolean NOT NULL DEFAULT true,
     require_mfa boolean NOT NULL DEFAULT false,
     status boolean NOT NULL DEFAULT true,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT uq_client_policy_realm_client UNIQUE (realm, client_type),
     CONSTRAINT ck_client_policy_realm CHECK (realm IN ('admin', 'app')),
     CONSTRAINT ck_client_policy_client_type CHECK (
       client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')
     ),
     CONSTRAINT ck_client_policy_max_sessions CHECK (max_sessions > 0)
   )`,
  // 内置行：on_new_login=reject 零回归；TTL 留 NULL 让 env 兜底生效。
  // realm 列在 179346 后已删 —— 用列存在性包裹，重放不报错（缺行由 179347 补齐）。
  // admin-desktop 的 require_cap=false 是合法端级档位（与 contract 默认同源）。
  `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'auth_client_policy'
       AND column_name = 'realm'
  ) THEN
    INSERT INTO auth_client_policy
       (realm, client_type, allow_concurrent, share_token, max_sessions,
        on_new_login, replace_scope, absolute_ttl_seconds,
        require_device, require_sign, require_cap, require_mfa, status)
     VALUES
       ('admin', 'admin-web', true, false, 5, 'reject', 'same_client', NULL, true, true, true, false, true),
       ('admin', 'admin-desktop', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true),
       ('app', 'miniapp', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true),
       ('app', 'mobile-app', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true)
     ON CONFLICT (realm, client_type) DO NOTHING;
  END IF;
END $$`,
]

const DOWN_SQL = [
  `DROP TABLE IF EXISTS auth_client_policy`,

  `DROP INDEX IF EXISTS idx_rt_client_session`,
  `ALTER TABLE auth_refresh_token DROP COLUMN IF EXISTS absolute_expires_at`,
  `ALTER TABLE auth_refresh_token DROP COLUMN IF EXISTS client_type`,
  `ALTER TABLE auth_refresh_token DROP COLUMN IF EXISTS realm`,

  `DROP INDEX IF EXISTS idx_sys_menu_realm`,
  `ALTER TABLE sys_menu DROP COLUMN IF EXISTS realm`,

  `ALTER TABLE sys_log_auth DROP COLUMN IF EXISTS realm`,
  `ALTER TABLE sys_log_auth DROP COLUMN IF EXISTS client_type`,

  // 回滚角色唯一约束：先删复合索引，再恢复 role_name 单列唯一。
  // 若回滚时库里已有跨 realm 同名角色，重建 uq_role_name 会失败 —— 这是有意的：
  // 先由运维清理跨域同名行，不静默丢数据。
  `DROP INDEX IF EXISTS uq_sys_role_realm_name`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_role_name ON sys_role (role_name)`,
  `ALTER TABLE sys_role DROP COLUMN IF EXISTS realm`,

  `DROP INDEX IF EXISTS idx_sys_user_realm`,
  `ALTER TABLE sys_user DROP COLUMN IF EXISTS realm`,
]

export class MultiClientKernel1793440000000 implements MigrationInterface {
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
