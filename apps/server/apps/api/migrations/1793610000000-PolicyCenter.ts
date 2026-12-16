// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Policy Center v1（ADR 0045 Phase 0）：三张新表（均幂等、可逆）：
 * - `sys_policy_value`：权威策略族当前值（uuid 主键 + policy_key 唯一 + jsonb value + version）
 * - `sys_policy_revision`：append-only 策略版本历史（key/scope/before/after/actor/reason/mode/version）
 * - `sys_policy_mode`：每族/规则 observe|enforce 状态 + 到期时间 + 乐观锁 version
 *
 * 不迁移 app_setting 既有数据（dev 阶段重建 / 兼容回读由迁移批次处理）；不种默认值，
 * 缺行时由服务端按 descriptor default / env 解析（零配置行为不变）。DOWN 直接删表。
 */

const UP_SQL = [
  `CREATE TABLE IF NOT EXISTS sys_policy_value (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     policy_key varchar(128) NOT NULL,
     value jsonb NOT NULL,
     version integer NOT NULL DEFAULT 1,
     updated_by uuid NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT ck_policy_value_version_positive CHECK (version > 0)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_value_policy_key ON sys_policy_value (policy_key)`,

  `CREATE TABLE IF NOT EXISTS sys_policy_revision (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     kind varchar(24) NOT NULL DEFAULT 'family-value',
     policy_key varchar(128) NOT NULL,
     scope jsonb NOT NULL DEFAULT '{}'::jsonb,
     scope_key text NOT NULL DEFAULT '{}',
     before jsonb NULL,
     after jsonb NULL,
     actor_id uuid NULL,
     actor_name text NULL,
     reason text NOT NULL,
     mode varchar(16) NOT NULL DEFAULT 'enforce',
     effective_at timestamptz NOT NULL DEFAULT now(),
     expires_at timestamptz NULL,
     version integer NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT ck_policy_revision_kind CHECK (kind IN ('client-policy', 'family-value', 'mode')),
     CONSTRAINT ck_policy_revision_mode CHECK (mode IN ('enforce', 'observe')),
     CONSTRAINT ck_policy_revision_version_nonnegative CHECK (version >= 0)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_policy_revision_kind_key_scope_version
     ON sys_policy_revision (kind, policy_key, scope_key, version)`,
  `CREATE INDEX IF NOT EXISTS idx_policy_revision_policy_key ON sys_policy_revision (policy_key)`,
  `CREATE INDEX IF NOT EXISTS idx_policy_revision_scope_key ON sys_policy_revision (scope_key)`,
  `CREATE INDEX IF NOT EXISTS idx_policy_revision_version ON sys_policy_revision (version)`,
  `CREATE INDEX IF NOT EXISTS idx_policy_revision_created_at ON sys_policy_revision (created_at)`,

  `CREATE TABLE IF NOT EXISTS sys_policy_mode (
     policy_key varchar(128) NOT NULL,
     scope_key text NOT NULL DEFAULT '{}',
     scope jsonb NOT NULL DEFAULT '{}'::jsonb,
     mode varchar(16) NOT NULL DEFAULT 'enforce',
     reason text NULL,
     expires_at timestamptz NULL,
     version integer NOT NULL DEFAULT 1,
     updated_by uuid NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (policy_key, scope_key),
     CONSTRAINT ck_policy_mode_mode CHECK (mode IN ('enforce', 'observe')),
     CONSTRAINT ck_policy_mode_version_positive CHECK (version > 0)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_policy_mode_policy_key ON sys_policy_mode (policy_key)`,
]

const DOWN_SQL = [
  `DROP TABLE IF EXISTS sys_policy_mode`,
  `DROP TABLE IF EXISTS sys_policy_revision`,
  `DROP TABLE IF EXISTS sys_policy_value`,
]

export class PolicyCenter1793610000000 implements MigrationInterface {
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
