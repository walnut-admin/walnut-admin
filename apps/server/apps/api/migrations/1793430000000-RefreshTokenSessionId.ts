// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `auth_refresh_token.session_id` 可空列 + 索引。
 *
 * RT 与会话此前只靠 JWT 载荷的 `sid` 弱关联，无法按单个会话撤销或审计归因。
 * 兼容：旧行 NULL 照常工作（滚动升级）；新行/轮换写 sid，refresh 时旧行回填，
 * 非空且与 JWT sid 不一致则 40102。`idx_rt_session` 服务按会话定位 RT 的查询。
 * UP 全幂等，DOWN 只删本迁移新增对象。
 */
const UP_SQL = [
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS session_id uuid`,
  `CREATE INDEX IF NOT EXISTS idx_rt_session
     ON auth_refresh_token (session_id)`,
]

const DOWN_SQL = [
  `DROP INDEX IF EXISTS idx_rt_session`,
  `ALTER TABLE auth_refresh_token
     DROP COLUMN IF EXISTS session_id`,
]

export class RefreshTokenSessionId1793430000000 implements MigrationInterface {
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
