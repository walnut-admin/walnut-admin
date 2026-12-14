// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * K7b · `auth_client_policy` 恢复 realm 维度：唯一键改为 `(realm, client_type)`，
 * 同一载体可在 admin / app 两个账号域下分别配置。
 *
 * 回填只发生一次（legacy 映射）；追加 `(admin, miniapp)` / `(admin, mobile-app)`
 * 全 NULL + status=false 占位行，K7c 才启用。UP 幂等；DOWN 删除占位行并恢复单列唯一，
 * 占位行被改配置 / 启用或出现跨 realm 同端多行时响亮失败（不静默丢数据）。
 * `// -- row:` 是 seed parity 可机读真源。
 */

const LEGACY_REALM_BACKFILL = `
  UPDATE auth_client_policy
     SET realm = CASE
       WHEN client_type IN ('admin-web', 'admin-desktop', 'admin-mobile') THEN 'admin'
       ELSE 'app'
     END
   WHERE realm IS NULL OR realm NOT IN ('admin', 'app')`

const UP_SQL = [
  // ── 1. 恢复 realm 列并以 legacy 映射一次性回填 ─────────────────────────────
  `ALTER TABLE auth_client_policy ADD COLUMN IF NOT EXISTS realm varchar(16)`,
  LEGACY_REALM_BACKFILL,
  `ALTER TABLE auth_client_policy ALTER COLUMN realm SET NOT NULL`,

  // ── 2. 唯一键从 client_type 单列切到 (realm, client_type) ──────────────────
  `DROP INDEX IF EXISTS uq_client_policy_client_type`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_realm_client_type
     ON auth_client_policy (realm, client_type)`,

  // ── 3. realm CHECK（幂等）─────────────────────────────────────────────────
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ck_client_policy_realm'
       AND conrelid = 'auth_client_policy'::regclass
  ) THEN
    ALTER TABLE auth_client_policy
      ADD CONSTRAINT ck_client_policy_realm CHECK (realm IN ('admin', 'app'));
  END IF;
END $$`,

  // ── 4. admin native 占位行：全 NULL + status=false（K7c 启用）──────────────
  // -- row:{"realm":"admin","clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":false}

  // -- row:{"realm":"admin","clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":false}

  `INSERT INTO auth_client_policy
     (realm, client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa, status)
   VALUES
     ('admin', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
     ('admin', 'mobile-app', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false)
   ON CONFLICT (realm, client_type) DO NOTHING`,
]

const DOWN_SQL = [
  // ── 1. 占位行：本迁移可以删；被改成显式配置 / 启用则失败（不静默丢配置）──────
  `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth_client_policy
     WHERE realm = 'admin'
       AND client_type IN ('miniapp', 'mobile-app')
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
         OR status = true)
  ) THEN
    RAISE EXCEPTION '179355 down: (admin, miniapp/mobile-app) 策略行已被修改或启用；请先导出/还原为全 NULL + status=false（不静默丢配置）';
  END IF;
END $$`,
  `DELETE FROM auth_client_policy
    WHERE realm = 'admin' AND client_type IN ('miniapp', 'mobile-app')`,

  // ── 2. 恢复 client_type 单列唯一前，跨 realm 同端多行必须失败（不静默删数据）──
  `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth_client_policy
     GROUP BY client_type
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION '179355 down: auth_client_policy 仍有同一 client_type 的跨 realm 多行；请先人工收敛（不静默删配置）';
  END IF;
END $$`,
  `DROP INDEX IF EXISTS uq_client_policy_realm_client_type`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_client_policy_client_type
     ON auth_client_policy (client_type)`,

  // ── 3. 删除 realm CHECK / 列 ──────────────────────────────────────────────
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_realm`,
  `ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS realm`,
]

export class AuthClientPolicyRealm1793550000000 implements MigrationInterface {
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
