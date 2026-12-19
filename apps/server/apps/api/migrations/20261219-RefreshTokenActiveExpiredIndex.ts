// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * R3-B2-W-03：refresh token 未撤销过期行的部分索引。
 * 过期清理查询：`WHERE revoked = false AND expired_at < now() ORDER BY expired_at`
 * （refresh.repo.service 的 findExpiredTokens / revokeExpiredTokensBatch）。
 * 既有 `idx_rt_expired (expired_at)` 仍包含已撤销的历史行；部分索引只收 `revoked = false`，
 * 让「未撤销且已过期」的清理/容量查询不必扫过历轮 rotate 的旧行。UP/DOWN 幂等，只做结构。
 */
const UP_SQL = [
  `CREATE INDEX IF NOT EXISTS idx_rt_active_expired
     ON auth_refresh_token (expired_at)
     WHERE revoked = false`,
]

const DOWN_SQL = [`DROP INDEX IF EXISTS idx_rt_active_expired`]

export class RefreshTokenActiveExpiredIndex2026121900000 implements MigrationInterface {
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
