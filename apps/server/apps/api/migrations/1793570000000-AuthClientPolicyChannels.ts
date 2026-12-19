// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `auth_client_policy` 新增通道白名单 / MFA setup 门槛两列，并种入
 * `(app, admin-web)` / `(app, admin-desktop)` 占位行（全 NULL + status=false；后续启用）。
 *
 * - `allowed_login_channels jsonb NULL`：NULL = 按 LOGIN_CHANNEL_POLICY 默认；数组 = 白名单
 *   （空数组 = 该端禁用全部登录方式）；解析时与静态矩阵取交集，不能扩大上限。
 * - `require_mfa_setup boolean NULL`：NULL = 按 REALM_POLICY；端级可显式覆盖。
 * - UP 幂等、DOWN 安全：占位行被改配置 / 启用则响亮失败（不静默丢配置）。
 * - `// -- row:` 是 seed parity 可机读真源（新列缺省按 null 归一）。
 */

const UP_SQL = [
  // ── 1. 新列（幂等）────────────────────────────────────────────────────────
  `ALTER TABLE auth_client_policy ADD COLUMN IF NOT EXISTS allowed_login_channels jsonb`,
  `ALTER TABLE auth_client_policy ADD COLUMN IF NOT EXISTS require_mfa_setup boolean`,

  // ── 2. CHECK：allowed_login_channels 只能是 jsonb 数组或 NULL ───────────────
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ck_client_policy_allowed_login_channels_array'
       AND conrelid = 'auth_client_policy'::regclass
  ) THEN
    ALTER TABLE auth_client_policy
      ADD CONSTRAINT ck_client_policy_allowed_login_channels_array
      CHECK (allowed_login_channels IS NULL OR jsonb_typeof(allowed_login_channels) = 'array');
  END IF;
END $$`,

  // ── 3. app × Web 占位行：全 NULL + status=false（后续启用）───────────────
  // -- row:{"realm":"app","clientType":"admin-web","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":false}

  // -- row:{"realm":"app","clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":false}

  `INSERT INTO auth_client_policy
     (realm, client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa,
      allowed_login_channels, require_mfa_setup, status)
   VALUES
     ('app', 'admin-web', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
     ('app', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false)
   ON CONFLICT (realm, client_type) DO NOTHING`,
]

const DOWN_SQL = [
  // ── 1. 占位行：本迁移可以删；被改成显式配置 / 启用则失败（不静默丢配置）──────
  `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'auth_client_policy'
       AND column_name = 'allowed_login_channels'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM auth_client_policy
       WHERE realm = 'app'
         AND client_type IN ('admin-web', 'admin-desktop')
         AND (allow_concurrent IS NOT NULL
           OR share_token IS NOT NULL
           OR max_sessions IS NOT NULL
           OR on_new_login IS NOT NULL
           OR replace_scope IS NOT NULL
           OR absolute_ttl_seconds IS NOT NULL
           OR require_device IS NOT NULL
           OR require_sign IS NOT NULL
           OR require_cap IS NOT NULL
           OR require_mfa IS NOT NULL
           OR allowed_login_channels IS NOT NULL
           OR require_mfa_setup IS NOT NULL
           OR status = true)
    ) THEN
      RAISE EXCEPTION '179357 down: (app, admin-web/admin-desktop) 策略行已被修改或启用；请先导出/还原为全 NULL + status=false（不静默丢配置）';
    END IF;
  END IF;
END $$`,
  `DELETE FROM auth_client_policy
    WHERE realm = 'app' AND client_type IN ('admin-web', 'admin-desktop')`,

  // ── 2. 删除 CHECK / 列 ────────────────────────────────────────────────────
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_allowed_login_channels_array`,
  `ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS allowed_login_channels`,
  `ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS require_mfa_setup`,
]

export class AuthClientPolicyChannels1793570000000 implements MigrationInterface {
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
