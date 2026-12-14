// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * `sys_lang.lang` 封闭到 contract 的 `Locale` 值集（`zh_CN` / `en_US`）。
 *
 * 值集真源三处同集：contract `Locale`、DTO `onlyIn` / OpenAPI enum、本 CHECK；
 * DTO ↔ CHECK 由 `dto-entity.drift.spec.ts` 的枚举三方守卫钉住。
 * 未知 lang 会让 locale message 静默回退 en_US，形成「新建成功、然后用英文」的失效态，
 * 所以这里先 DELETE 非法行再幂等重建约束（归一会撞 `uq_lang` / `uq_locale_lang_key`，
 * 且把日语翻译改名成英文是伪造语义）。down 只回滚 schema，不复活被删行；生产未上线。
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
