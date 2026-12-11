// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `auth_refresh_token` 的「未撤销现役行恒恰一行」从应用层约定下沉到 DB。
 *
 * 部分唯一索引 `UNIQUE (user_id, device_id) WHERE revoked = false`：只收现役行，
 * revoke-and-insert 的历史行不参与；与 `uq_jti` 守不同维度。应用层把 23505 翻译成
 * 受控 40109（DuplicateSignIn），索引是最后防线。
 * 存量先收敛：同维度多出来的现役行按 `created_at` 留最新、其余撤销
 * （reason = `forceQuitOnline`），避免 CREATE UNIQUE INDEX 在有脏数据的库上失败。
 */
const ACTIVE_UNIQUE_INDEX = 'uq_rt_active_device_user'

const UP_SQL = [
  // 1. 存量收敛：同 (user_id, device_id) 只留最新的现役行，其余置撤销（幂等）
  `UPDATE auth_refresh_token
     SET revoked = true, revoke_reason = 'forceQuitOnline'
   WHERE revoked = false
     AND id IN (
       SELECT id FROM (
         SELECT id, row_number() OVER (
           PARTITION BY user_id, device_id
           ORDER BY created_at DESC, id DESC
         ) AS rn
         FROM auth_refresh_token
         WHERE revoked = false
       ) ranked
       WHERE ranked.rn > 1
     )`,

  // 2. 不变量落库（部分唯一索引：只约束现役行）
  `CREATE UNIQUE INDEX ${ACTIVE_UNIQUE_INDEX}
     ON auth_refresh_token (user_id, device_id)
     WHERE revoked = false`,
]

const DOWN_SQL = [`DROP INDEX IF EXISTS ${ACTIVE_UNIQUE_INDEX}`]

export class RefreshTokenActiveUnique1793370000000 implements MigrationInterface {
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
