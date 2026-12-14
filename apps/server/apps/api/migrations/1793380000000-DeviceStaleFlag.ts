// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `sys_device` 的「无真实浏览器活动的残留行」只标记、不删除（新增 `stale`）。
 *
 * 物理删行会抹掉 `banned` / `locked`（封禁绕过），且 cookie 还在而行没了会让
 * DeviceGuard 回源查不到、返回 40605 且无重建路径。`stale` 不参与鉴权，
 * 设备重新 `initial` 时写回 false；partial index 只收 stale 行，供后续留存清理。
 */
const STALE_INDEX = 'idx_device_stale'

const UP_SQL = [
  `ALTER TABLE sys_device ADD COLUMN IF NOT EXISTS stale boolean NOT NULL DEFAULT false`,
  `CREATE INDEX IF NOT EXISTS ${STALE_INDEX} ON sys_device (updated_at) WHERE stale = true`,
]

const DOWN_SQL = [
  `DROP INDEX IF EXISTS ${STALE_INDEX}`,
  `ALTER TABLE sys_device DROP COLUMN IF EXISTS stale`,
]

export class DeviceStaleFlag1793380000000 implements MigrationInterface {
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
