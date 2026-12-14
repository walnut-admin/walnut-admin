// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 组织基础表：`sys_dept`（部门树）/ `sys_post`（岗位）/ `sys_employee`（职工）。
 *
 * 结构真源：`data-scope-design.md` §4 与 `postgres-migration-phase2.md` §2。
 * 部门树用邻接表 + 递归 CTE，`parent_id` 自引用 RESTRICT；职工与 `sys_user` 分离，
 * `user_id` 唯一可空、不建 FK（删账号不销毁人事记录）；`dept_id` / `post_id` RESTRICT，
 * 未定岗为 NULL，岗位单岗直挂。字符串枚举一律 varchar + CHECK。
 * 约束命名 `pk_/fk_/ck_/uq_/idx_`；up/down 对称，global-setup 做全量回滚验证。
 */

/** up 的 DDL 语句（单数组按序执行；down 反序 DROP） */
export const ORG_FOUNDATION_UP: string[] = [
  // ============================================================
  // 1. sys_dept —— 部门（自引用树）
  // ============================================================
  `CREATE TABLE sys_dept (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    parent_id uuid NULL,
    dept_code varchar(64) NOT NULL,
    dept_name text NOT NULL,
    leader text NULL,
    phone text NULL,
    email text NULL,
    sort_order integer NOT NULL DEFAULT 0,
    status varchar(16) NOT NULL DEFAULT 'enabled',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pk_sys_dept PRIMARY KEY (id),
    CONSTRAINT fk_dept_parent FOREIGN KEY (parent_id) REFERENCES sys_dept (id) ON DELETE RESTRICT,
    CONSTRAINT ck_dept_status CHECK (status IN ('enabled', 'disabled'))
  )`,
  'CREATE UNIQUE INDEX uq_dept_code ON sys_dept (dept_code)',
  // partial index：根节点 parent_id 为 NULL，全量表索引无意义（对齐 idx_menu_pid）
  'CREATE INDEX idx_dept_parent ON sys_dept (parent_id) WHERE "parent_id" IS NOT NULL',

  // ============================================================
  // 2. sys_post —— 岗位（平表）
  // ============================================================
  `CREATE TABLE sys_post (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    post_code varchar(64) NOT NULL,
    post_name text NOT NULL,
    sort_order integer NOT NULL DEFAULT 0,
    status varchar(16) NOT NULL DEFAULT 'enabled',
    remark text NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pk_sys_post PRIMARY KEY (id),
    CONSTRAINT ck_post_status CHECK (status IN ('enabled', 'disabled'))
  )`,
  'CREATE UNIQUE INDEX uq_post_code ON sys_post (post_code)',
  'CREATE INDEX idx_post_status ON sys_post (status)',

  // ============================================================
  // 3. sys_employee —— 职工（人事记录，与登录账号分离）
  // ============================================================
  `CREATE TABLE sys_employee (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    employee_no varchar(64) NOT NULL,
    employee_name text NOT NULL,
    dept_id uuid NOT NULL,
    post_id uuid NULL,
    user_id uuid NULL,
    entry_date timestamptz NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pk_sys_employee PRIMARY KEY (id),
    CONSTRAINT fk_employee_dept FOREIGN KEY (dept_id) REFERENCES sys_dept (id) ON DELETE RESTRICT,
    CONSTRAINT fk_employee_post FOREIGN KEY (post_id) REFERENCES sys_post (id) ON DELETE RESTRICT,
    CONSTRAINT ck_employee_status CHECK (status IN ('probation', 'active', 'resigned'))
  )`,
  'CREATE UNIQUE INDEX uq_employee_no ON sys_employee (employee_no)',
  // 「一号一职工」：绑定后的 user_id 全库唯一；NULL（未绑账号）不受限
  'CREATE UNIQUE INDEX uq_employee_user ON sys_employee (user_id) WHERE "user_id" IS NOT NULL',
  'CREATE INDEX idx_employee_dept ON sys_employee (dept_id)',
  // FK 反查（岗位删除前计数、按岗位列职工）—— PG 的 FK 不自动建索引（phase2 2.5）
  'CREATE INDEX idx_employee_post ON sys_employee (post_id) WHERE "post_id" IS NOT NULL',
]

export const ORG_FOUNDATION_DOWN: string[] = [
  'DROP TABLE IF EXISTS sys_employee',
  'DROP TABLE IF EXISTS sys_post',
  'DROP TABLE IF EXISTS sys_dept',
]

export class OrgFoundation1793320975988 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of ORG_FOUNDATION_UP) {
      await queryRunner.query(sql)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of ORG_FOUNDATION_DOWN) {
      await queryRunner.query(sql)
    }
  }
}
