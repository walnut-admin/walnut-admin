// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * P0-4（2026-12-10）：`auth_refresh_token.session_id` 可空列 + 索引。
 *
 * 背景：RT 行与会话此前只靠 RT JWT 载荷里的 `sid` 弱关联 —— 要撤「某台设备上的某个
 * 会话」只能按 `(user_id, device_id)` 整组撤，审计也无法把一次刷新归因到具体会话。
 *
 * 兼容口径（计划 §4.3）：
 * - 旧行 `session_id = NULL` 照常工作（滚动升级窗口）；
 * - 新行与每轮轮换写入 `session_id`（RT JWT 的 sid）；
 * - refresh 时若旧行为空则回填；行值非空且与 JWT sid 不一致 → 40102。
 *
 * `idx_rt_session` 服务「按会话定位 RT」的查询（会话管理 API 的前置，P1-5）。
 * UP 全幂等（IF NOT EXISTS），本地库可重复执行；DOWN 只删本迁移新增的对象。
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
