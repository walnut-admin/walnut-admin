// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * ADR 0044：desktop / mobile-app 四行 auth_client_policy 的 require_cap 归一 NULL
 *（继承 capSolver='cap-js' 默认 true）；admin-web / miniapp 不动。缺行补全 NULL +
 * status=true；显式 false/true 重置为 NULL，其它列保留。DOWN 保持/还原 NULL（旧
 * contract 默认不要求 CAP），显式非 NULL 时响亮失败；UP 幂等。
 */

const TARGET_ROWS_SQL = `(
  (realm = 'admin' AND client_type = 'admin-desktop')
  OR (realm = 'app' AND client_type = 'admin-desktop')
  OR (realm = 'admin' AND client_type = 'mobile-app')
  OR (realm = 'app' AND client_type = 'mobile-app')
)`

const DOWN_EXPLICIT_CAP_GUARD = `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth_client_policy
     WHERE ${TARGET_ROWS_SQL}
       AND require_cap IS NOT NULL
  ) THEN
    RAISE EXCEPTION '179359 down: desktop/mobile 策略行 require_cap 已被显式配置；请先导出/还原为 NULL（不静默丢配置）';
  END IF;
END $$`

const UP_SQL = [
  // ── 1. 四行归一：require_cap = NULL（继承 capSolver 能力默认 = true）──────────
  // 缺行补齐为全 NULL + status=true；已存在行只清 require_cap，保留其它显式配置。
  // -- row:{"realm":"admin","clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"realm":"app","clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"realm":"admin","clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"realm":"app","clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  `INSERT INTO auth_client_policy
     (realm, client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa,
      allowed_login_channels, require_mfa_setup, status)
   VALUES
     ('admin', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true),
     ('app', 'admin-desktop', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true),
     ('admin', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true),
     ('app', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true)
   ON CONFLICT (realm, client_type) DO UPDATE SET require_cap = NULL, updated_at = now()
   WHERE auth_client_policy.require_cap IS NOT NULL`,
]

const DOWN_SQL = [
  DOWN_EXPLICIT_CAP_GUARD,
  // 还原为 NULL（179350 归一后的历史形态；旧 contract 下 NULL 默认 require_cap=false）
  `UPDATE auth_client_policy
      SET require_cap = NULL,
          updated_at = now()
    WHERE ${TARGET_ROWS_SQL}`,
]

export class EnableStandardCapForDesktopMobile1793590000000 implements MigrationInterface {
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
