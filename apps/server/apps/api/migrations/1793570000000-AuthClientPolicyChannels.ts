// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `auth_client_policy` 新增通道白名单 / MFA setup 门槛两列。
 *
 * - `allowed_login_channels jsonb NULL`：NULL = 按 LOGIN_CHANNEL_POLICY 默认；数组 = 白名单
 *   （空数组 = 该端禁用全部登录方式）；解析时与静态矩阵取交集，不能扩大上限。
 * - `require_mfa_setup boolean NULL`：NULL = 按端策略 / 角色安全属性默认；端级可显式覆盖。
 * - 四端策略行已由 179344/179347 播种、179350 归一、179356 启用；本迁移只加列，
 *   不新增 / 不重写策略行（`// -- row:` 是最终四端矩阵的 parity 可机读真源）。
 * - UP 幂等、DOWN 删两列与 CHECK（显式配置随列删除；回滚到 179356 形态）。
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

  // ── 3. 最终四端策略矩阵（本迁移不改写任何行；列缺省按 null 归一）──────────
  // -- row:{"clientType":"admin-web","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"clientType":"admin-desktop","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":"replace","replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"clientType":"mobile-app","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}
]

const DOWN_SQL = [
  // 删除 CHECK / 列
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
