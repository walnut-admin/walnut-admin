// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 纠正迁移（2026-11-29）：`sys_log_operate.operation` 收回 NULL —— 修复**已应用**迁移的漂移。
 *
 * ## 漂移是什么
 * 实体 `libs/system/src/logs/operate/entity/log-operate.entity.ts` 是 `nullable: true`，
 * `1792922206018-InitSchema.ts` 现在也写 `operation varchar(32) NULL`，但**存量 dev 库**
 * 的列是 `NOT NULL`（PG 自动约束 `sys_log_operate_operation_not_null`）。
 * 根因：InitSchema 在 **2026-10-26（提交 3152c2b6，B8 日志旁路 PG 化）** 被回改成 NULL，
 * 而 TypeORM 的 `migration:run` 按 migrations 表跳过已应用记录 —— 文件改了，库不动。
 *
 * ## 运行时后果（本次修复的判据）
 * crud 装饰器全量写面不传 `operateType`，TypeORM 对 undefined 列生成
 * `INSERT INTO sys_log_operate (..., "operation", ...) VALUES (..., DEFAULT, ...)`；
 * 列 NOT NULL 且无 DEFAULT ⇒ PG 23502 ⇒ operate-log 拦截器（fire-and-forget）静默吞掉
 * 整行日志。修复前实测：`INSERT ... (title, action_type, operation) VALUES (..., DEFAULT)`
 * 直接 23502；修复后同一语句落 NULL 成功。
 *
 * ## 为什么改列而不是只改实体
 * 列属性是库侧真源：实体改回去只会让「新库按 InitSchema 建出 NULL、老库 NOT NULL」的
 * 分叉继续存在。所以新库（InitSchema 已是 NULL）不做任何事，老库补一次 DROP NOT NULL。
 *
 * ## 幂等
 * `ALTER COLUMN ... DROP NOT NULL` 本身对已 nullable 的列不报错；这里仍先查
 * information_schema 再改，让「已修过的库再跑一次」在 SQL 层面就是零操作（审计时能一眼看出
 * 这迁移是否真的动过列）。down 同理：已是 NOT NULL 就不动。
 *
 * down 恢复 NOT NULL 时若表内已有 operation IS NULL 的行会撞 23502 —— 这是**刻意保留的
 * 响亮失败**（同 UserLockPwdAttempts 的 down 口径）：先人工决定那些日志行的去留，
 * 别让回滚把「operation 缺失」的历史事实悄悄抹掉。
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
