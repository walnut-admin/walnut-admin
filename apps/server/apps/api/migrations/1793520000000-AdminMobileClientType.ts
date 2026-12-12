// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `admin-mobile` 端（M0a 数据面）：三处 `client_type` CHECK 放宽值集 + 策略种子行。
 *
 * contract 已新增 `ClientType.ADMIN_MOBILE`（admin realm），但既有库 CHECK 仍是四端值集，
 * 写入 RT / 审计 / 策略行会 23514。基线（179344 建表 / 179346 的 CLIENT_TYPE_CHECK）已同步；
 * 本迁移只服务既有库。种子只落全 NULL + status=true，默认值由 createDefaultClientPolicy
 * 决定（`// -- row:` 是 parity 真源）。UP 幂等；DOWN 先删本迁移拥有的种子行再恢复四端 CHECK，
 * RT / 审计仍有 admin-mobile 行、或种子行被改成显式配置时响亮失败（不静默丢数据）。
 */
const CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE = `client_type IN ('admin-web', 'admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app')`
const CLIENT_TYPE_CHECK_ORIGINAL = `client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`

const UP_SQL = [
  // ── 1. 放宽三处 CHECK（先放宽，种子行才能插进去）──────────────────────────
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type`,
  `ALTER TABLE auth_refresh_token ADD CONSTRAINT ck_rt_client_type CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_client_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_client_type CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type`,
  `ALTER TABLE auth_client_policy ADD CONSTRAINT ck_client_policy_client_type CHECK (${CLIENT_TYPE_CHECK_WITH_ADMIN_MOBILE})`,

  // ── 2. 策略种子：全配置列 NULL + status=true（默认值由 contract 决定）──────
  // -- row:{"clientType":"admin-mobile","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

  `INSERT INTO auth_client_policy
     (client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa, status)
   VALUES
     ('admin-mobile', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true)
   ON CONFLICT (client_type) DO NOTHING`,
]

const DOWN_SQL = [
  // ── 1. 不能回退的数据：明确失败（不静默删 RT / 审计）──────────────────────
  `DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth_refresh_token WHERE client_type = 'admin-mobile') THEN
    RAISE EXCEPTION '179352 down: auth_refresh_token 仍有 admin-mobile 会话行；请先撤销/清理这些行（不静默删数据）';
  END IF;
  IF EXISTS (SELECT 1 FROM sys_log_auth WHERE client_type = 'admin-mobile') THEN
    RAISE EXCEPTION '179352 down: sys_log_auth 仍有 admin-mobile 审计行；请先归档/清理这些行（不静默删审计）';
  END IF;
END $$`,

  // ── 2. 策略行：本迁移的种子行可以删；被改成显式配置则失败，不静默丢配置───
  `DO $$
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
         OR require_mfa IS NOT NULL
         OR status = false)
  ) THEN
    RAISE EXCEPTION '179352 down: auth_client_policy.admin-mobile 已改为显式配置；请先导出/还原为全 NULL + status=true（不静默丢配置）';
  END IF;
END $$`,
  `DELETE FROM auth_client_policy WHERE client_type = 'admin-mobile'`,

  // ── 3. 恢复四端 CHECK ─────────────────────────────────────────────────────
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_client_type`,
  `ALTER TABLE auth_client_policy ADD CONSTRAINT ck_client_policy_client_type CHECK (${CLIENT_TYPE_CHECK_ORIGINAL})`,
  `ALTER TABLE auth_refresh_token DROP CONSTRAINT IF EXISTS ck_rt_client_type`,
  `ALTER TABLE auth_refresh_token ADD CONSTRAINT ck_rt_client_type CHECK (${CLIENT_TYPE_CHECK_ORIGINAL})`,
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_client_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_client_type CHECK (${CLIENT_TYPE_CHECK_ORIGINAL})`,
]

export class AdminMobileClientType1793520000000 implements MigrationInterface {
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
