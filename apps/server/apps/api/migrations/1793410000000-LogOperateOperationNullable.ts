// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 纠正迁移：`sys_log_operate.operation` 收回 NULL，修复已应用迁移的漂移。
 *
 * 实体与 InitSchema 已写 NULL，但存量库的列仍是 NOT NULL（InitSchema 被回改后
 * migration:run 按 migrations 表跳过已应用记录）。运行时 crud 装饰器不传 operation，
 * 生成 INSERT ... DEFAULT 会撞 23502，operate-log 拦截器静默吞掉整行日志。
 * 列属性是库侧真源，所以老库补一次 DROP NOT NULL；新库已是 NULL 则零操作。
 * 幂等：先查 information_schema 再改；down 遇存量 NULL 行会响亮失败，刻意保留。
 */

const COLUMN_QUERY = `SELECT is_nullable FROM information_schema.columns
  WHERE table_schema = current_schema() AND table_name = 'sys_log_operate' AND column_name = 'operation'`

const DROP_NOT_NULL = `ALTER TABLE sys_log_operate ALTER COLUMN operation DROP NOT NULL`

const SET_NOT_NULL = `ALTER TABLE sys_log_operate ALTER COLUMN operation SET NOT NULL`

async function isNullable(queryRunner: QueryRunner): Promise<boolean | null> {
  // `QueryRunner.query()` 的返回是 any（无泛型参数）—— 显式断言成窄形状，
  // 既避免 `no-unsafe-assignment` 噪音，也让下面的 `is_nullable` 有类型。
  const rows = (await queryRunner.query(COLUMN_QUERY)) as Array<{ is_nullable: string }>
  const value = rows[0]?.is_nullable

  if (value === undefined) return null

  return value === 'YES'
}

export class LogOperateOperationNullable1793410000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const nullable = await isNullable(queryRunner)

    // 列不存在 —— 不是本迁移的战场（InitSchema 会建出 NULL 形态），明确跳过而不是炸
    if (nullable === null || nullable === true) return

    await queryRunner.query(DROP_NOT_NULL)
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const nullable = await isNullable(queryRunner)

    // 已是 NOT NULL（或列不存在）= 无需回滚
    if (nullable !== true) return

    await queryRunner.query(SET_NOT_NULL)
  }
}
