// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * C10-2（D9）：`sys_lang.lang` 封闭到 contract 的 `Locale` 值集。
 *
 * ## 为什么需要 schema 级约束
 * 值集在 DTO 层已有 `onlyIn`（`lang.dto.ts`），但代码判据绕得过去 —— 脚本、
 * 临时 SQL、漏校验的新写腿都能插入 `ja_JP`；而 locale message 端点对未知
 * lang 会**静默回退 en_US**（`locale.service.ts` 的 `getLocaleMessage`），
 * 管理员看到的是「新建成功、然后用英文」的失效态。CHECK 是最后一层代码
 * 绕不过去的守卫：写入非法值直接 23514（带约束名），而不是铸出一行不可用的语言。
 *
 * 三个值集真源必须同集：contract `Locale`（`packages/platform-any/contract/src/i18n.ts`）、
 * DTO `onlyIn`/OpenAPI enum、本 CHECK。DTO ↔ CHECK 的静态对账由
 * `apps/api/src/common/dto/__tests__/dto-entity.drift.spec.ts` 的枚举三方守卫钉住
 * （本约束已登记进 `ENUM_SOURCE_CASES`，且 InitSchema 的建表 DDL 同步带同一约束）。
 *
 * ## 先清非法行再建约束（与 DeviceIdFormCheck 的差别）
 * `DeviceIdFormCheck` 把数据清理留在部署 pre-step，追求 down 的真可逆；本迁移的
 * 清理对象是「语言清单里的不可用行」—— 它们本就不该存在，且只可能来自管理员误插：
 * - 策略：**DELETE 非法行**，不是 UPDATE 归一。归一到 en_US 会撞 `uq_lang`（最多
 *   一行能改过去），还要把其余行的 locale 翻译合并进 en_US，撞 `uq_locale_lang_key`；
 *   即便能合并，把日语翻译改名成英文也是伪造语义。删除 = 连同其不可用的翻译一起消失。
 * - 外键：`sys_locale.lang_id → sys_lang.id ON DELETE CASCADE`（InitSchema
 *   `fk_locale_lang`），所以 DELETE lang 行会自动带走其 locale 行，无需先删子表；
 *   全库没有其它表引用 sys_lang。
 * - 顺序：先 DELETE（否则 ADD CONSTRAINT 在存量脏行上直接 23514），再 DROP IF EXISTS
 *   + ADD —— 对「新库（InitSchema 已带约束）」与「存量库（没有约束）」都幂等，
 *   重复执行到 ADD 前是零操作。
 *
 * ## down
 * 只回滚 schema（DROP CONSTRAINT），**不复活被删的非法行**（数据操作不属于迁移回滚；
 * 与 UserLockPwdAttempts / LogOperateOperationNullable 的 down 口径一致）。回滚后
 * DTO 层校验仍在，非法值仍进不了 API —— CHECK 只是 DB 侧最后防线。
 *
 * 生产未上线 ⇒ 没有需要保留的非法语言；存量 dev / e2e 库若插过测试语言，
 * 本轮迁移会按上述策略清掉（这正是 D9 要消灭的失效态）。
 */
const CONSTRAINT = 'ck_sys_lang_lang'

/** 与 contract Locale 逐字一致（migration 拿不到 workspace 别名，按仓内先例复制一份） */
const LOCALE_VALUES = ['zh_CN', 'en_US']

const UP_SQL = [
  // 1) 清存量非法行（locale 级联，见头注释）
  `DELETE FROM sys_lang WHERE lang NOT IN (${LOCALE_VALUES.map((v) => `'${v}'`).join(', ')})`,
  // 2) 幂等重建约束（PG 没有 ADD CONSTRAINT IF NOT EXISTS）
  `ALTER TABLE sys_lang DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
  `ALTER TABLE sys_lang ADD CONSTRAINT ${CONSTRAINT} CHECK (lang IN (${LOCALE_VALUES.map((v) => `'${v}'`).join(', ')}))`,
]

const DOWN_SQL = [`ALTER TABLE sys_lang DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`]

export class SysLangLocaleCheck1793420000000 implements MigrationInterface {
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
