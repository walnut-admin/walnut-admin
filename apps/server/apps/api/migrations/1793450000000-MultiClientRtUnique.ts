// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 多端 RT 唯一索引收口。
 *
 * 1. 现役行唯一索引 `(user_id, device_id)` → `(user_id, device_id, client_type)`：
 *    同设备可并存 web / 桌面壳 / 小程序 / App 多端会话，不再互相 40109。
 * 2. 补 `sys_role.realm` 索引；删除无使用点的 `idx_rt_client_session`。
 * 部分唯一索引仍只收 `revoked = false`；索引名保持 `uq_rt_active_device_user`，
 * 应用层 23505 → 40109 翻译只认这个约束名。
 */
const UP_SQL = [
  `DROP INDEX IF EXISTS uq_rt_active_device_user`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_rt_active_device_user
     ON auth_refresh_token (user_id, device_id, client_type)
     WHERE revoked = false`,
  `CREATE INDEX IF NOT EXISTS idx_sys_role_realm ON sys_role (realm)`,
  `DROP INDEX IF EXISTS idx_rt_client_session`,
]

const DOWN_SQL = [
  // 回滚前先收敛：同设备多端现役行在旧 2 列唯一索引下会冲突 —— 只保留每设备最近一行，
  // 其余按「端替换」语义撤销。
  `WITH ranked AS (
     SELECT id,
            row_number() OVER (
              PARTITION BY user_id, device_id
              ORDER BY created_at DESC
            ) AS rn
       FROM auth_refresh_token
      WHERE revoked = false
   )
   UPDATE auth_refresh_token rt
      SET revoked = true, revoke_reason = 'versionUpgrade'
     FROM ranked
    WHERE rt.id = ranked.id AND ranked.rn > 1`,
  `DROP INDEX IF EXISTS uq_rt_active_device_user`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_rt_active_device_user
     ON auth_refresh_token (user_id, device_id)
     WHERE revoked = false`,
  `DROP INDEX IF EXISTS idx_sys_role_realm`,
  `CREATE INDEX IF NOT EXISTS idx_rt_client_session
     ON auth_refresh_token (client_type, session_id)`,
]

export class MultiClientRtUnique1793450000000 implements MigrationInterface {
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
