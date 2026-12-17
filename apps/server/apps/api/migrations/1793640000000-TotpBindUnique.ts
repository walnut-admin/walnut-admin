// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * TOTP 绑定并发去重（每 user/device/type 只允许一行）：
 * - UP 收敛存量重复 totp 行（启用优先 → 最近使用 → 最近更新 → id）；
 * - 加部分唯一索引 uq_user_mfa_totp_device (user_id, type, device_id) WHERE type='totp'；
 * - 幂等：重复 UP 不再删行；DOWN 仅删本次新增索引。
 */

const UP_SQL = [
  `WITH ranked AS (
     SELECT id,
            row_number() OVER (
              PARTITION BY user_id, type, device_id
              ORDER BY status DESC, last_used_at DESC NULLS LAST, updated_at DESC, id DESC
            ) AS rn
       FROM sys_user_mfa
      WHERE type = 'totp'
   )
   DELETE FROM sys_user_mfa m
    USING ranked r
    WHERE m.id = r.id
      AND r.rn > 1`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_user_mfa_totp_device
     ON sys_user_mfa (user_id, type, device_id)
     WHERE type = 'totp'`,
]

const DOWN_SQL = [`DROP INDEX IF EXISTS uq_user_mfa_totp_device`]

export class TotpBindUnique1793640000000 implements MigrationInterface {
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
