// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 数据权限二期批 2：`app_demo.dept_id`（示范表的行级部门归属）。
 *
 * 结构真源：`data-scope-phase2-3-plan.md` §1.2 方案 A（冗余列，索引友好）。
 * `dept_id` 可空：历史行或创建者没有职工行时为 NULL，只有 ALL 档位可见；SELF 仍按
 * owner 看到自己创建的行。FK RESTRICT（有 demo 行的部门不许删）。回填在基类 create：
 * 创建者 `sys_employee.dept_id`，注册表项用 `fillDeptOnCreate: true` 开启。
 * `idx_demo_dept` 用 partial（`WHERE dept_id IS NOT NULL`），无部门行不进索引。
 */
export const DATA_SCOPE_PHASE2_DEMO_DEPT_UP: string[] = [
  `ALTER TABLE app_demo
    ADD COLUMN dept_id uuid NULL,
    ADD CONSTRAINT fk_demo_dept FOREIGN KEY (dept_id) REFERENCES sys_dept (id) ON DELETE RESTRICT`,
  'CREATE INDEX idx_demo_dept ON app_demo (dept_id) WHERE "dept_id" IS NOT NULL',
  `COMMENT ON COLUMN app_demo.dept_id IS '所属部门（数据权限部门系档位的行级归属；create 回填创建者 sys_employee.dept_id，无职工行为 NULL = 仅 ALL 可见）'`,
]

export const DATA_SCOPE_PHASE2_DEMO_DEPT_DOWN: string[] = [
  'DROP INDEX IF EXISTS idx_demo_dept',
  'ALTER TABLE app_demo DROP CONSTRAINT IF EXISTS fk_demo_dept',
  'ALTER TABLE app_demo DROP COLUMN IF EXISTS dept_id',
]

export class DataScopePhase2DemoDept1793350000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of DATA_SCOPE_PHASE2_DEMO_DEPT_UP) {
      await queryRunner.query(sql)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of DATA_SCOPE_PHASE2_DEMO_DEPT_DOWN) {
      await queryRunner.query(sql)
    }
  }
}
