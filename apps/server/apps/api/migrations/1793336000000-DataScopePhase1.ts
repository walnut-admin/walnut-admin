// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 数据权限一期：`sys_role.data_scope` + `app_demo.created_by`。
 *
 * 结构真源：`apps/docs/src/zh-CN/content/plans/data-scope-design.md` §4 / §5。
 * 三档 1=ALL / 2=SELF / 3=CUSTOM，用 `smallint + CHECK`（值集变更不走 ALTER TYPE）。
 * 回填：root=ALL、visitor=SELF（visitor 放行所有 list/read，落到 ALL 会全量可读），
 * 其余角色保持默认 1。`app_demo.created_by` 是可空松引用，partial index 服务 SELF/CUSTOM。
 */
export const DATA_SCOPE_PHASE1_UP: string[] = [
  // ============================================================
  // 1. sys_role.data_scope（1 ALL / 2 SELF / 3 CUSTOM）
  // ============================================================
  `ALTER TABLE sys_role
    ADD COLUMN data_scope smallint NOT NULL DEFAULT 1,
    ADD CONSTRAINT ck_role_data_scope CHECK (data_scope IN (1, 2, 3))`,
  `COMMENT ON COLUMN sys_role.data_scope IS '数据权限档位：1=ALL 2=SELF 3=CUSTOM（data-scope-design.md §4）'`,
  // root 恒 ALL（显式回填，语义自证）
  `UPDATE sys_role SET data_scope = 1 WHERE role_name = 'root'`,
  // visitor 仅本人（见文件头：permission.guard 对 visitor 放行所有 list/read）
  `UPDATE sys_role SET data_scope = 2 WHERE role_name = 'visitor'`,

  // ============================================================
  // 2. app_demo.created_by（示范 owner 列，基类 create 自动填充）
  // ============================================================
  `ALTER TABLE app_demo ADD COLUMN created_by uuid NULL`,
  `CREATE INDEX idx_demo_created_by ON app_demo (created_by) WHERE "created_by" IS NOT NULL`,
  `COMMENT ON COLUMN app_demo.created_by IS '创建者（数据权限 owner 列；松引用 sys_user.id，不建 FK）'`,
]

export const DATA_SCOPE_PHASE1_DOWN: string[] = [
  'DROP INDEX IF EXISTS idx_demo_created_by',
  'ALTER TABLE app_demo DROP COLUMN IF EXISTS created_by',
  `ALTER TABLE sys_role
    DROP CONSTRAINT IF EXISTS ck_role_data_scope,
    DROP COLUMN IF EXISTS data_scope`,
]

export class DataScopePhase11793336000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of DATA_SCOPE_PHASE1_UP) {
      await queryRunner.query(sql)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of DATA_SCOPE_PHASE1_DOWN) {
      await queryRunner.query(sql)
    }
  }
}
