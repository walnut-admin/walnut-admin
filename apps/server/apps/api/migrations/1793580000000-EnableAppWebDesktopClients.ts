// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 启用 `(app, admin-web)` / `(app, admin-desktop)` 策略行，让 app 账号可在 Web / 桌面壳登录
 * （OTP / OPAQUE / QR 双域）。UP 只翻 status=true，保留显式配置；DOWN 退回 status=false，
 * 已有显式配置时响亮失败（不静默丢配置）；UP 幂等，UP/DOWN 不对称与 179356 同口径。
 * `// -- row:` 是 seed parity 可机读真源（配置列缺省按 null 归一）。
 */

const APP_WEB_CONFIGURED_GUARD = `DO $$
BEGIN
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
         OR require_mfa_setup IS NOT NULL)
  ) THEN
    RAISE EXCEPTION '179358 down: (app, admin-web/admin-desktop) 策略行已有显式配置；请先导出/还原为全 NULL（不静默丢配置）';
  END IF;
END $$`

const UP_SQL = [
  // ── 1. 启用 app × Web 两行：只翻 status，保留显式配置（NULL 继承默认）──────
  // -- row:{"realm":"app","clientType":"admin-web","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"realm":"app","clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  `INSERT INTO auth_client_policy (realm, client_type, status)
   VALUES
     ('app', 'admin-web', true),
     ('app', 'admin-desktop', true)
   ON CONFLICT (realm, client_type) DO UPDATE SET status = true, updated_at = now()
   WHERE auth_client_policy.status = false`,
]

const DOWN_SQL = [
  // ── 1. 有显式配置时失败（停用会让配置失效）───────────────────────────────
  APP_WEB_CONFIGURED_GUARD,
  `UPDATE auth_client_policy
      SET status = false,
          updated_at = now()
    WHERE realm = 'app'
      AND client_type IN ('admin-web', 'admin-desktop')`,
]

export class EnableAppWebDesktopClients1793580000000 implements MigrationInterface {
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
