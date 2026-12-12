// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 删除 `sys_user_device.link_type` 死列。
 *
 * 该列（含 CHECK `ck_user_device_link_type`）从引入起就没有写入方与消费方：
 * 用户-设备绑定关系由 `(user_id, device_id)` 唯一行本身表达，客户端形态由会话 /
 * RT 行的 `client_type` 表达，与设备绑定无关。保留一个恒为 'system' 的列只会让
 * schema 与文档继续误导。存量库按本迁移删除，基线 InitSchema 已同步不再建列。
 */
const UP_SQL = [
  `ALTER TABLE sys_user_device DROP CONSTRAINT IF EXISTS ck_user_device_link_type`,
  `ALTER TABLE sys_user_device DROP COLUMN IF EXISTS link_type`,
]

const DOWN_SQL = [
  `ALTER TABLE sys_user_device
     ADD COLUMN IF NOT EXISTS link_type varchar(8) NOT NULL DEFAULT 'system'`,
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ck_user_device_link_type'
       AND conrelid = 'sys_user_device'::regclass
  ) THEN
    ALTER TABLE sys_user_device
      ADD CONSTRAINT ck_user_device_link_type
      CHECK (link_type IN ('user', 'admin', 'system'));
  END IF;
END $$`,
]

export class UserDeviceDropLinkType1793480000000 implements MigrationInterface {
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
