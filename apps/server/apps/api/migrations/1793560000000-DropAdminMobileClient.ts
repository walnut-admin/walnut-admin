// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * K7c · 移除 admin-mobile 载体，四端策略矩阵启用。
 *
 * RT 行直接删（无兼容层）；admin-mobile 策略行显式配置时失败，否则删；
 * 四端（admin-web / admin-desktop / miniapp / mobile-app）保持启用（缺行补全 NULL + status=true，
 * 已有行只翻 status，保留显式配置）；两处 CHECK 收窄到四端。
 * `sys_log_auth` 不动：审计历史值不可变，CHECK 继续接受 admin-mobile，代码不再写。
 * UP 幂等；DOWN 恢复 CHECK / admin-mobile 过渡行，**不恢复业务数据**。
 * `// -- row:` 是最终四端策略矩阵的 parity 可机读真源。
 */

const CLIENT_TYPE_CHECK_FOUR = `client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`
const CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE = `client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')`

const ADMIN_MOBILE_CONFIGURED_GUARD = `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth_client_policy
     WHERE client_type = 'admin-mobile'
       AND (allow_concurrent IS NOT NULL
         OR share_token IS NOT NULL
         OR max_sessions IS NOT NULL
         OR on_new_login IS NOT NULL
         OR replace_scope IS NOT NULL
         OR absolute_ttl_seconds IS NOT NULL
         OR require_device IS NOT NULL
         OR require_sign IS NOT NULL
         OR require_cap IS NOT NULL
         OR require_mfa IS NOT NULL)
  ) THEN
    RAISE EXCEPTION '179356 up: admin-mobile 策略行已改为显式配置；请先导出/还原为全 NULL（不静默丢配置）';
  END IF;
END $$`

const UP_SQL = [
  // ── 1. admin-mobile 会话行：开发阶段直接删（无兼容层 / 无 token 转换）─────────
  `DELETE FROM auth_refresh_token WHERE client_type = 'admin-mobile'`,

  // ── 2. 过渡策略行：显式配置时失败；本迁移拥有的过渡行可以删 ───────────────
  ADMIN_MOBILE_CONFIGURED_GUARD,
  `DELETE FROM auth_client_policy WHERE client_type = 'admin-mobile'`,

  // ── 3. 四端策略矩阵启用：status=true，其余配置列保持 NULL（默认继承）────────
  // 只在 status=false 时翻转；已有显式配置原样保留（不丢配置）。

  // -- row:{"clientType":"admin-web","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

  // -- row:{"clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

  // -- row:{"clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":"replace","replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

  // -- row:{"clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

  `INSERT INTO auth_client_policy (client_type, status)
   VALUES
     ('admin-web', true),
     ('admin-desktop', true),
     ('miniapp', true),
     ('mobile-app', true)
   ON CONFLICT (client_type) DO UPDATE SET status = true, updated_at = now()
   WHERE auth_client_policy.status = false`,

  // ── 4. 收窄 CHECK（RT / 策略只接受四端；审计 CHECK 保留历史值）─────────────
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type`,
  `ALTER TABLE auth_refresh_token ADD CONSTRAINT ck_rt_client_type CHECK (${CLIENT_TYPE_CHECK_FOUR})`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type`,
  `ALTER TABLE auth_client_policy ADD CONSTRAINT ck_client_policy_client_type CHECK (${CLIENT_TYPE_CHECK_FOUR})`,
]

const DOWN_SQL = [
  // ── 1. 恢复 admin-mobile 的 CHECK，再恢复过渡策略行 ──────────────────────
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type`,
  `ALTER TABLE auth_client_policy ADD CONSTRAINT ck_client_policy_client_type CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,
  `INSERT INTO auth_client_policy
     (client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa, status)
   VALUES
     ('admin-mobile', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true)
   ON CONFLICT (client_type) DO NOTHING`,
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type`,
  `ALTER TABLE auth_refresh_token ADD CONSTRAINT ck_rt_client_type CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,
]

export class DropAdminMobileClient1793560000000 implements MigrationInterface {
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
