// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 四端策略矩阵启用（原 app × Web 双端开启动作在全局模型下并入四端矩阵）。
 *
 * 四端（admin-web / admin-desktop / miniapp / mobile-app）策略行存在即启用：
 * 缺行补全全 NULL + status=true；已有行只把 status 翻回 true，保留显式配置
 * （配置缺省继承 contract / client policy service 默认）。
 * DOWN 在 admin-web / admin-desktop 两行仍无显式配置时退回 status=false，
 * 有显式配置则响亮失败（不静默丢配置）；UP 幂等，UP/DOWN 不对称与 179356 同口径。
 * `// -- row:` 是最终四端策略矩阵的 parity 可机读真源。
 */

const WEB_DESKTOP_CONFIGURED_GUARD = `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth_client_policy
     WHERE client_type IN ('admin-web', 'admin-desktop')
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
    RAISE EXCEPTION '179358 down: admin-web / admin-desktop 策略行已有显式配置；请先导出/还原为全 NULL（不静默丢配置）';
  END IF;
END $$`

const UP_SQL = [
  // ── 1. 四端启用：只翻 status，保留显式配置（NULL 继承默认）────────────────
  // -- row:{"clientType":"admin-web","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":"replace","replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  `INSERT INTO auth_client_policy (client_type, status)
   VALUES
     ('admin-web', true),
     ('admin-desktop', true),
     ('miniapp', true),
     ('mobile-app', true)
   ON CONFLICT (client_type) DO UPDATE SET status = true, updated_at = now()
   WHERE auth_client_policy.status = false`,
]

const DOWN_SQL = [
  // ── 1. 有显式配置时失败（停用会让配置失效）───────────────────────────────
  WEB_DESKTOP_CONFIGURED_GUARD,
  `UPDATE auth_client_policy
      SET status = false,
          updated_at = now()
    WHERE client_type IN ('admin-web', 'admin-desktop')`,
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
