// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 多端内核表结构：clientType / 绝对上限 / 端级策略。
 *
 * 1. `sys_log_auth` / `auth_refresh_token` 增加 `client_type`（旧行默认 admin-web）；
 *    `auth_refresh_token.absolute_expires_at`（旧行回填 `expired_at`，不提前杀会话）。
 * 2. `auth_client_policy` 表 + 四条内置行提供端级策略落点；`client_type` 全局唯一。
 * 3. 角色 / 菜单唯一键保持全局口径（`uq_role_name` / `uq_menu_name`，见 InitSchema），
 *    同角色名 / 同菜单名全局只允许一行。
 * 兼容：列均带 DEFAULT 或可空；UP 幂等。
 */
const UP_SQL = [
  // ── 1. 登录审计的端维度 ────────────────────────────────────────────────────
  `ALTER TABLE sys_log_auth
     ADD COLUMN IF NOT EXISTS client_type varchar(24) NOT NULL DEFAULT 'admin-web'`,

  // ── 2. RT 端类型 / 绝对上限 ────────────────────────────────────────────────
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS client_type varchar(24) NOT NULL DEFAULT 'admin-web'`,
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS absolute_expires_at timestamptz`,
  // 存量行：绝对上限 = 当前滑动过期时间（不提前杀会话，也不凭空延长）
  `UPDATE auth_refresh_token
      SET absolute_expires_at = expired_at
    WHERE absolute_expires_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_rt_client_session
     ON auth_refresh_token (client_type, session_id)`,

  // ── 3. 端级策略 ─────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS auth_client_policy (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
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
     CONSTRAINT ck_client_policy_client_type CHECK (
       client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')
     ),
     CONSTRAINT ck_client_policy_max_sessions CHECK (max_sessions > 0)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_client_type
     ON auth_client_policy (client_type)`,
  // 内置行：四端（admin-web / admin-desktop / miniapp / mobile-app）各一条，
  // on_new_login=reject 零回归；TTL 留 NULL 让 env 兜底生效。
  // admin-desktop 的 require_cap=false 是合法端级档位（与 contract 默认同源）。
  `INSERT INTO auth_client_policy
     (client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa, status)
   VALUES
     ('admin-web', true, false, 5, 'reject', 'same_client', NULL, true, true, true, false, true),
     ('admin-desktop', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true),
     ('miniapp', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true),
     ('mobile-app', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true)
   ON CONFLICT (client_type) DO NOTHING`,
]

const DOWN_SQL = [
  `DROP TABLE IF EXISTS auth_client_policy`,

  `DROP INDEX IF EXISTS idx_rt_client_session`,
  `ALTER TABLE auth_refresh_token DROP COLUMN IF EXISTS absolute_expires_at`,
  `ALTER TABLE auth_refresh_token DROP COLUMN IF EXISTS client_type`,

  `ALTER TABLE sys_log_auth DROP COLUMN IF EXISTS client_type`,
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
