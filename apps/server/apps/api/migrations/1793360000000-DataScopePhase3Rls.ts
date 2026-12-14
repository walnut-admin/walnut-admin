// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 数据权限三期：RLS RESTRICTIVE 硬上限（部门 + 本人天花板）；结构真源
 * `data-scope-phase2-3-plan.md` §2。
 * - 运行时用 `walnut_app`（NOBYPASSRLS）；谓词包成 STABLE 函数，`data_scope_mode()`
 *   缺省 anonymous（fail-closed），仅显式 all/scoped/system 或管理角色放行。
 * - 七张注册表 ENABLE + FORCE RLS；每表 PERMISSIVE 基线 + RESTRICTIVE 天花板
 *   （RESTRICTIVE 只做 AND、不能单独授予访问）。
 * - sys_user / sys_employee 的 WITH CHECK 要求 dept_id 未改变，防横向扩权。
 * 与应用层 scope 是冗余天花板：应用层算明细，RLS 保证漏 WHERE 也越不出部门/本人。
 */
const ROLE = 'walnut_app'

/**
 * 引导密码：仅本地开发 / 集成测试库。生产预建角色时本迁移跳过 CREATE ROLE，
 * 不会覆盖生产密码（见上方说明）。
 */
const BOOTSTRAP_PASSWORD = 'walnut_app_dev_only'

const RLS_TABLES = [
  'sys_user',
  'sys_log_operate',
  'sys_log_auth',
  'app_monitor_user',
  'sys_deleted',
  'app_demo',
  'sys_employee',
] as const

/**
 * 每张表的策略谓词（owner 列 + 可选 dept 列 + allowAnonymous）。
 *
 * `using` 管「能看到哪些行」，`withCheck` 管「写出来的新行长什么样」——绝大多数表两者
 * 相同；sys_user / sys_employee 的 WITH CHECK 额外收窄：
 * 本人行只有在 **dept_id 未改变**（等于账号当前部门）时才允许写，防止 SELF/DEPT 用户
 * 把自家 dept_id 改成天花板外的部门，借下一次 DEPT 解析横向扩权。部门腿仍保留，
 * 让部门管理员能改本部门内的职工/账号。
 */
interface IWalnutDataScopePolicyExpression {
  using: string
  withCheck: string
}

const POLICY_EXPRESSIONS: Record<(typeof RLS_TABLES)[number], IWalnutDataScopePolicyExpression> = {
  // sys_user：SELF = 本人账号行（id 即 owner）；部门系档位按 dept_id
  sys_user: {
    using:
      'app.data_scope_allow_all() OR id = app.data_scope_user_id() OR dept_id = ANY(app.data_scope_dept_ids())',
    // WITH CHECK：部门腿放行；本人行要求新 dept 与账号当前 dept 一致（防横向改部门）
    withCheck:
      'app.data_scope_allow_all() OR dept_id = ANY(app.data_scope_dept_ids()) OR (id = app.data_scope_user_id() AND dept_id IS NOT DISTINCT FROM app.data_scope_user_dept_id())',
  },
  // 操作日志：按操作者过滤；无部门列（应用层部门系档位恒假）
  sys_log_operate: {
    using: 'app.data_scope_allow_all() OR user_id = app.data_scope_user_id()',
    withCheck: 'app.data_scope_allow_all() OR user_id = app.data_scope_user_id()',
  },
  // 登录日志：失败登录 user_id 为 NULL —— 仅 ALL/system 可见（审计面收敛）
  sys_log_auth: {
    using: 'app.data_scope_allow_all() OR user_id = app.data_scope_user_id()',
    withCheck: 'app.data_scope_allow_all() OR user_id = app.data_scope_user_id()',
  },
  // 在线监控：匿名访客行（user_id IS NULL）对浏览者共享（应用层 allowAnonymous）
  app_monitor_user: {
    using: 'app.data_scope_allow_all() OR user_id = app.data_scope_user_id() OR user_id IS NULL',
    withCheck:
      'app.data_scope_allow_all() OR user_id = app.data_scope_user_id() OR user_id IS NULL',
  },
  // 回收站：按删除者过滤
  sys_deleted: {
    using: 'app.data_scope_allow_all() OR deleted_by = app.data_scope_user_id()',
    withCheck: 'app.data_scope_allow_all() OR deleted_by = app.data_scope_user_id()',
  },
  // 示范表：owner + 行级部门归属（二期方案 A）
  app_demo: {
    using:
      'app.data_scope_allow_all() OR created_by = app.data_scope_user_id() OR dept_id = ANY(app.data_scope_dept_ids())',
    withCheck:
      'app.data_scope_allow_all() OR created_by = app.data_scope_user_id() OR dept_id = ANY(app.data_scope_dept_ids())',
  },
  // 职工：绑定账号（owner）或所属部门
  sys_employee: {
    using:
      'app.data_scope_allow_all() OR user_id = app.data_scope_user_id() OR dept_id = ANY(app.data_scope_dept_ids())',
    // WITH CHECK：部门腿放行；本人行要求新 dept 与账号当前 dept 一致（防横向改部门）
    withCheck:
      'app.data_scope_allow_all() OR dept_id = ANY(app.data_scope_dept_ids()) OR (user_id = app.data_scope_user_id() AND dept_id IS NOT DISTINCT FROM app.data_scope_user_dept_id())',
  },
}

const UP_SQL: string[] = [
  // ============================================================
  // 0. schema app（函数容器；不对 PUBLIC 开放）
  // ============================================================
  'CREATE SCHEMA IF NOT EXISTS app',
  'REVOKE ALL ON SCHEMA app FROM PUBLIC',

  // ============================================================
  // 1. STABLE 读取函数（策略谓词的唯一 DB 侧入口）
  // ============================================================

  // 缺省 **anonymous（fail-closed）**：未显式 set_config 的连接一律 0 行 / 写入拒绝。
  // 系统读腿（登录链 / guard / 日志旁写 / 心跳 / 测试清理）必须显式进入 system 事务；
  // 迁移/导出/seed 走管理角色（DATABASE_PG_USER，superuser/BYPASSRLS）天然绕 RLS。
  `CREATE OR REPLACE FUNCTION app.data_scope_mode() RETURNS text
    LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('app.data_scope.mode', true), ''), 'anonymous')
    $$`,
  `CREATE OR REPLACE FUNCTION app.data_scope_user_id() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('app.data_scope.user_id', true), '')::uuid
    $$`,
  `CREATE OR REPLACE FUNCTION app.data_scope_dept_ids() RETURNS uuid[]
    LANGUAGE sql STABLE AS $$
      SELECT CASE
        WHEN current_setting('app.data_scope.dept_ids', true) IS NULL
          OR current_setting('app.data_scope.dept_ids', true) = '' THEN '{}'::uuid[]
        ELSE string_to_array(current_setting('app.data_scope.dept_ids', true), ',')::uuid[]
      END
    $$`,
  `CREATE OR REPLACE FUNCTION app.data_scope_user_dept_id() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('app.data_scope.user_dept_id', true), '')::uuid
    $$`,
  `CREATE OR REPLACE FUNCTION app.data_scope_allow_all() RETURNS boolean
    LANGUAGE sql STABLE AS $$
      SELECT app.data_scope_mode() IN ('all', 'system')
    $$`,
  'REVOKE ALL ON FUNCTION app.data_scope_mode(), app.data_scope_user_id(), app.data_scope_dept_ids(), app.data_scope_user_dept_id(), app.data_scope_allow_all() FROM PUBLIC',

  // ============================================================
  // 2. 专用角色 + 权限（先建角色，后授权）
  // ============================================================
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
      CREATE ROLE ${ROLE} LOGIN PASSWORD '${BOOTSTRAP_PASSWORD}'
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
  END $$`,
  `DO $$ BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO ${ROLE}', current_database());
  END $$`,
  `GRANT USAGE ON SCHEMA public, app TO ${ROLE}`,
  // DML 精确集合：不给 DDL / TRUNCATE
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`,
  `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`,
  // 迁移账本不收进运行时权限面（ALL TABLES 会把它带上；运行时 migrationsRun=false）
  `REVOKE ALL PRIVILEGES ON TABLE migrations FROM ${ROLE}`,
  // 后续迁移新建的表/序列自动继承同一组权限（前提：后续迁移由同一角色执行）
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLE}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${ROLE}`,
  `GRANT EXECUTE ON FUNCTION app.data_scope_mode(), app.data_scope_user_id(), app.data_scope_dept_ids(), app.data_scope_user_dept_id(), app.data_scope_allow_all() TO ${ROLE}`,

  // ============================================================
  // 3. 七张注册表：ENABLE + FORCE + RESTRICTIVE 策略
  // ============================================================
  ...RLS_TABLES.map((table) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`),
  ...RLS_TABLES.map((table) => `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`),
  ...RLS_TABLES.flatMap((table) => [
    // 基线 PERMISSIVE：PG 的 RESTRICTIVE 只做 AND、不能单独授予访问 —— 只有 RESTRICTIVE
    // 时默认拒绝（0 行 / INSERT 全撞策略）。这一条显式授予全表访问，天花板由下面的
    // RESTRICTIVE 收窄；未来新增的宽策略也只能与天花板同时满足，不会放大范围。
    `DROP POLICY IF EXISTS p_data_scope_access ON ${table}`,
    `CREATE POLICY p_data_scope_access ON ${table}
      AS PERMISSIVE
      FOR ALL
      TO ${ROLE}
      USING (true)
      WITH CHECK (true)`,
    `DROP POLICY IF EXISTS p_data_scope_ceiling ON ${table}`,
    `CREATE POLICY p_data_scope_ceiling ON ${table}
      AS RESTRICTIVE
      FOR ALL
      TO ${ROLE}
      USING (${POLICY_EXPRESSIONS[table].using})
      WITH CHECK (${POLICY_EXPRESSIONS[table].withCheck})`,
  ]),
]

const DOWN_SQL: string[] = [
  ...RLS_TABLES.flatMap((table) => [
    `DROP POLICY IF EXISTS p_data_scope_ceiling ON ${table}`,
    `DROP POLICY IF EXISTS p_data_scope_access ON ${table}`,
    `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`,
  ]),

  // 函数与 schema
  'DROP FUNCTION IF EXISTS app.data_scope_allow_all()',
  'DROP FUNCTION IF EXISTS app.data_scope_user_dept_id()',
  'DROP FUNCTION IF EXISTS app.data_scope_dept_ids()',
  'DROP FUNCTION IF EXISTS app.data_scope_user_id()',
  'DROP FUNCTION IF EXISTS app.data_scope_mode()',
  'DROP SCHEMA IF EXISTS app',

  // 回收本库权限。**不 DROP ROLE**：角色是集群级对象，同一个 PG 实例上的其他库
  // （dev 库 / 集成库）可能仍持有它的授权或连接 —— `DROP ROLE` 会因跨库依赖失败，
  // 也会把「可逆性验证」变成环境耦合。角色生命周期由运维显式管理（幂等 CREATE）。
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM ${ROLE}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM ${ROLE}`,
  `REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${ROLE}`,
  `REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${ROLE}`,
]

export class DataScopePhase3Rls1793360000000 implements MigrationInterface {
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
