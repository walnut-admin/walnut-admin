/**
 * Demo 模板数据的固定配置：锚点、seed、表清单（FK 拓扑序）+ 写模式。
 * manifest v1 的口径与 `db-planes` 的读取契约对齐（见 verification-artifacts/.../demo-template-data-plan.md）。
 */

export const DEMO_GENERATOR = 'walnut-db-demo-seed@1'
export const DEMO_DATASET_VERSION = '2026-12-18.v1'
export const DEMO_SEED = 'walnut-demo-2026-12-18'

/** 默认锚点（Asia/Shanghai 22:30 夜间任务口径）；DEFAULT_AS_OF / MIN_AS_OF 均以此为基准 */
export const DEFAULT_AS_OF = '2026-12-18T14:30:00.000Z'

/** 唯一允许的 `--as-of` 下界：早于它会让固定历史日期落到锚点之后 */
export const MIN_AS_OF = DEFAULT_AS_OF

/** 相对仓库根的默认输出目录（CLI 以 process.cwd() 为 repo root） */
export const DEFAULT_OUT_DIR = 'apps/server/db/demo'

/** base seed 目录（只读：校验 demo 角色引用的 menu / 内置 role 是否存在） */
export const BASE_SEED_DIR = 'apps/server/db/seed'

export type DemoWriteMode = 'upsert' | 'insert' | 'append'

export interface DemoTableSpec {
  name: string
  primaryKey: readonly string[]
  writeMode: DemoWriteMode
  /** 外部（不在 bundle 内）或内部父表依赖；`seed:` 前缀表示基线 seed 表 */
  dependsOn: readonly string[]
}

/**
 * 固定装载顺序（FK 拓扑序）。manifest.tables 与此顺序一致。
 * 写模式与 db-planes catalog 取更严格者后一致：
 * - upsert：dept/post/role/user/employee/device/user_device/preference/app_demo
 * - insert：role_menu/role_dept/user_role（冲突 DO NOTHING，不表达撤销）
 * - append：log_auth/log_operate/app_monitor_user/app_error（已存在 id 一律不覆盖）
 */
export const TABLE_SPECS: readonly DemoTableSpec[] = [
  { name: 'sys_dept', primaryKey: ['id'], writeMode: 'upsert', dependsOn: [] },
  { name: 'sys_post', primaryKey: ['id'], writeMode: 'upsert', dependsOn: [] },
  { name: 'sys_role', primaryKey: ['id'], writeMode: 'upsert', dependsOn: [] },
  {
    name: 'sys_user',
    primaryKey: ['id'],
    writeMode: 'upsert',
    dependsOn: ['sys_dept', 'sys_role', 'seed:sys_role'],
  },
  {
    name: 'sys_employee',
    primaryKey: ['id'],
    writeMode: 'upsert',
    dependsOn: ['sys_dept', 'sys_post', 'sys_user'],
  },
  {
    name: 'sys_role_menu',
    primaryKey: ['role_id', 'menu_id'],
    writeMode: 'insert',
    dependsOn: ['sys_role', 'seed:sys_menu'],
  },
  {
    name: 'sys_role_dept',
    primaryKey: ['role_id', 'dept_id'],
    writeMode: 'insert',
    dependsOn: ['sys_role', 'sys_dept'],
  },
  {
    name: 'sys_user_role',
    primaryKey: ['user_id', 'role_id'],
    writeMode: 'insert',
    dependsOn: ['sys_user', 'sys_role', 'seed:sys_role'],
  },
  {
    name: 'sys_user_preference',
    primaryKey: ['id'],
    writeMode: 'upsert',
    dependsOn: ['sys_user'],
  },
  { name: 'sys_device', primaryKey: ['id'], writeMode: 'upsert', dependsOn: [] },
  {
    name: 'sys_user_device',
    primaryKey: ['id'],
    writeMode: 'upsert',
    dependsOn: ['sys_user', 'sys_device'],
  },
  {
    name: 'app_demo',
    primaryKey: ['id'],
    writeMode: 'upsert',
    dependsOn: ['sys_dept', 'sys_user'],
  },
  { name: 'sys_log_auth', primaryKey: ['id'], writeMode: 'append', dependsOn: [] },
  { name: 'sys_log_operate', primaryKey: ['id'], writeMode: 'append', dependsOn: [] },
  {
    name: 'app_monitor_user',
    primaryKey: ['id'],
    writeMode: 'append',
    dependsOn: ['sys_user', 'sys_device'],
  },
  { name: 'app_error', primaryKey: ['id'], writeMode: 'append', dependsOn: ['sys_user'] },
]

export const DEMO_TABLES: readonly string[] = TABLE_SPECS.map((spec) => spec.name)

export function tableSpec(name: string): DemoTableSpec {
  const spec = TABLE_SPECS.find((item) => item.name === name)
  if (spec === undefined) throw new Error(`未登记的 demo 表：${name}`)
  return spec
}

/**
 * 禁止进入 bundle 的表（db-planes 会直接报错）：凭据 / 密钥 / 运行时策略 / 大资产 / 迁移账本。
 * `sys_deleted` / `sys_user_lock` 同样禁入（运行时状态，不伪造）。
 */
export const FORBIDDEN_TABLES: readonly string[] = [
  'sys_user_identity',
  'sys_user_mfa',
  'sys_user_oauth',
  'sys_user_wechat',
  'auth_refresh_token',
  'auth_device_key',
  'sys_user_lock',
  'sys_deleted',
  'app_key',
  'sys_policy_mode',
  'sys_policy_revision',
  'sys_policy_value',
  'auth_client_policy',
  'shared_area',
  'migrations',
]

/** 基线 seed 负责、不在 demo bundle 重复的表 */
export const BASELINE_SEED_TABLES: readonly string[] = [
  'app_setting',
  'sys_dict_type',
  'sys_dict_data',
  'sys_lang',
  'sys_locale',
  'sys_menu',
  'sys_role', // 仅内置角色；demo 只新增 3 行
  'sys_user', // 仅 admin/visitor；demo 只新增
  'sys_user_role', // 仅 2 条内置绑定；demo 只新增
  'sys_role_menu', // 仅内置授权；demo 只新增
]

/** base seed 里被 demo 引用、需要目标库存在的内置角色（不复制行） */
export const BUILTIN_ROLE_IDS = {
  admin: '09240451-323b-5349-9d58-7635f638a24d',
  developer: 'eeb5619e-48ef-52a9-860a-c3d90dc5b97c',
  visitor: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
  'app-user': '929c8e52-b0f6-5971-ad1b-39b3ff548d50',
} as const

export type BuiltinRoleKey = keyof typeof BUILTIN_ROLE_IDS

/** 隔离验证库名守卫：只有 walnut_demo_* 才允许 apply / verify-db */
export const DEMO_DB_NAME_RE = /^walnut_demo_[a-z0-9_]+$/
