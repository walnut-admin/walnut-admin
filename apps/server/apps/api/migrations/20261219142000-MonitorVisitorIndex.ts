// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * monitor 在线访客：`visitor_id` 去全局唯一、改为普通索引 + 可空（同指纹多设备各记真实 visitorId）。
 * UP：删 `uq_monitor_visitor` → `idx_monitor_visitor (visitor_id)` 非唯一 → `visitor_id` DROP NOT NULL。
 * DOWN：删普通索引 → 重建唯一索引 → 恢复 NOT NULL；**有重复 / NULL visitor_id 时回滚会失败**
 * （门禁禁止新 migration 含 DML，需先人工清理数据）。UP/DOWN 幂等，只做结构。
 * 背景与验证：apps/docs/src/zh-CN/content/plans/auth-module-audit-2026-12-15-ledger.md §11。
 */
const UP_SQL = [
  `DROP INDEX IF EXISTS uq_monitor_visitor`,
  `ALTER TABLE app_monitor_user ALTER COLUMN visitor_id DROP NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_monitor_visitor ON app_monitor_user (visitor_id)`,
]

const DOWN_SQL = [
  `DROP INDEX IF EXISTS idx_monitor_visitor`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_monitor_visitor ON app_monitor_user (visitor_id)`,
  `ALTER TABLE app_monitor_user ALTER COLUMN visitor_id SET NOT NULL`,
]

export class MonitorVisitorIndex2026121914200 implements MigrationInterface {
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
