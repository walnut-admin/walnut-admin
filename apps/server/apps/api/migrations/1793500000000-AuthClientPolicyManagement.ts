// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 端级策略管理面（R2 批次 A）：加 version；配置列改可空（NULL=继承 env/默认）；
 * 逐字段把仍等于内置默认的值归一为 NULL（不按 updated_at 时间启发式）；加 CHECK。
 * DOWN 先回填 NOT NULL 默认值再让旧代码上线。种子 `// -- row:` 是 parity 真源。
 */

// -- row:{"clientType":"admin-web","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

// -- row:{"clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

// -- row:{"clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":"replace","replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

// -- row:{"clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"status":true}

const UP_SQL = [
  // ── 1. 乐观锁版本 ─────────────────────────────────────────────────────────
  `ALTER TABLE auth_client_policy
     ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1`,

  // ── 2. 配置列改可空（status / client_type / id / 时间列不变）──────────────
  `ALTER TABLE auth_client_policy ALTER COLUMN allow_concurrent DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN share_token DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN max_sessions DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN on_new_login DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN replace_scope DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_device DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_sign DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_cap DROP NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_mfa DROP NOT NULL`,

  // ── 3. 逐字段归一：仍等于内置默认 → NULL（继承 env / 默认）────────────────
  // 布尔默认 allow_concurrent/device/sign=true、share/mfa=false；require_cap 只有 admin-web=true。
  // 枚举/数值默认 reject / same_client / 5；不按 updated_at 判断（179347 会改种子时间）。
  `UPDATE auth_client_policy SET allow_concurrent = NULL WHERE allow_concurrent = true`,
  `UPDATE auth_client_policy SET share_token = NULL WHERE share_token = false`,
  `UPDATE auth_client_policy SET max_sessions = NULL WHERE max_sessions = 5`,
  `UPDATE auth_client_policy SET on_new_login = NULL WHERE on_new_login = 'reject'`,
  `UPDATE auth_client_policy SET replace_scope = NULL WHERE replace_scope = 'same_client'`,
  `UPDATE auth_client_policy SET require_device = NULL WHERE require_device = true`,
  `UPDATE auth_client_policy SET require_sign = NULL WHERE require_sign = true`,
  `UPDATE auth_client_policy
      SET require_cap = NULL
    WHERE (client_type = 'admin-web' AND require_cap = true)
       OR (client_type IN ('admin-desktop', 'admin-mobile', 'miniapp', 'mobile-app') AND require_cap = false)`,
  `UPDATE auth_client_policy SET require_mfa = NULL WHERE require_mfa = false`,

  // 缺行端不补行：无行 = 全部继承（与 179347 的四条种子共存；行仍保留 status / version）
  // 179347 已保证四端各一行；这里不重复 INSERT，避免把运营删掉的行「复活」。

  // ── 4. CHECK（应用层校验之外的 DB 防御；幂等）─────────────────────────────
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_client_policy_max_sessions_positive'
  ) THEN
    ALTER TABLE auth_client_policy
      ADD CONSTRAINT ck_client_policy_max_sessions_positive
      CHECK (max_sessions IS NULL OR max_sessions > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_client_policy_absolute_ttl_positive'
  ) THEN
    ALTER TABLE auth_client_policy
      ADD CONSTRAINT ck_client_policy_absolute_ttl_positive
      CHECK (absolute_ttl_seconds IS NULL OR absolute_ttl_seconds > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_client_policy_version_positive'
  ) THEN
    ALTER TABLE auth_client_policy
      ADD CONSTRAINT ck_client_policy_version_positive CHECK (version > 0);
  END IF;
END $$`,
]

const DOWN_SQL = [
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_version_positive`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_absolute_ttl_positive`,
  `ALTER TABLE auth_client_policy DROP CONSTRAINT IF EXISTS ck_client_policy_max_sessions_positive`,

  // 回填默认值（与 contract createDefaultClientPolicy 同源），旧代码可读。
  // require_cap 按端：admin-web=true，其余 false；absolute_ttl_seconds 保持 NULL。
  `UPDATE auth_client_policy SET allow_concurrent = COALESCE(allow_concurrent, true)`,
  `UPDATE auth_client_policy SET share_token = COALESCE(share_token, false)`,
  `UPDATE auth_client_policy SET max_sessions = COALESCE(max_sessions, 5)`,
  `UPDATE auth_client_policy SET on_new_login = COALESCE(on_new_login, 'reject')`,
  `UPDATE auth_client_policy SET replace_scope = COALESCE(replace_scope, 'same_client')`,
  `UPDATE auth_client_policy SET require_device = COALESCE(require_device, true)`,
  `UPDATE auth_client_policy SET require_sign = COALESCE(require_sign, true)`,
  `UPDATE auth_client_policy
      SET require_cap = COALESCE(require_cap, client_type = 'admin-web')`,
  `UPDATE auth_client_policy SET require_mfa = COALESCE(require_mfa, false)`,

  `ALTER TABLE auth_client_policy ALTER COLUMN allow_concurrent SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN share_token SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN max_sessions SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN on_new_login SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN replace_scope SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_device SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_sign SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_cap SET NOT NULL`,
  `ALTER TABLE auth_client_policy ALTER COLUMN require_mfa SET NOT NULL`,

  `ALTER TABLE auth_client_policy DROP COLUMN IF EXISTS version`,
]

export class AuthClientPolicyManagement1793500000000 implements MigrationInterface {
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
