// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `sys_device.device_id` 的形态 CHECK：「设备身份由服务端签发」的 schema 落款。
 *
 * 代码判据在 `libs/const/src/app/device.ts` 的 `isValidDeviceId`，但脚本 / 临时 SQL /
 * 漏校验的新写腿能绕过去；CHECK 是最后一层，写入非法形态直接 23514（带约束名）。
 * 正则因 migration 拿不到 `@walnut-server/*` 别名而复制一份，drift spec 钉住两边同形。
 * 存量非法行由部署 pre-step 清理（连带 monitor 行，避免孤儿 visitor_id），本迁移保持
 * schema-only，down 才能真正回到「没有这条约束」。不加 fingerprint_hash / ON UPDATE
 * CASCADE 的理由：前者会把合法指纹漂移变成永久 40099，后者会静默改写子表。
 */
const CONSTRAINT = 'ck_device_device_id_form'

/** 与服务端签发同形：`WALNUT_DEVICE_ID_PREFIX` + 32 位小写 hex（drift spec 钉住两边一致） */
const DEVICE_ID_REGEX = '^d1_[0-9a-f]{32}$'

const UP_SQL = [
  // 不加 IF NOT EXISTS 的等价物（PG 没有 ADD CONSTRAINT IF NOT EXISTS）：重复执行应当报错 ——
  // 那意味着有人手工加过约束，静默跳过会让「schema 从哪来」失去唯一答案。
  `ALTER TABLE sys_device ADD CONSTRAINT ${CONSTRAINT} CHECK (device_id ~ '${DEVICE_ID_REGEX}')`,
]

const DOWN_SQL = [`ALTER TABLE sys_device DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`]

export class DeviceIdFormCheck1793390000000 implements MigrationInterface {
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
