/**
 * 表级同步策略 —— 数据平面的**唯一策略真源**（数据分类 / 权威 / 写入模式 / 自然键）。
 *
 * 1. 同一张表可双向流动，但同一行只有一个权威：Demo bundle 固定 ID 属 Demo，Prod 随机 ID 属 Prod；
 * 2. 凭据 / 密钥 / 会话 / 环境私有表永不跨环境（`--only`、`--privacy` 都打不开）；
 * 3. 新表默认拒绝：仅 catalog 登记表，或 Demo→Prod 可加性新表（目标库缺失 + 非敏感名 + manifest 声明 /
 *    `--allow-new-tables`）才同步；写入模式取严（stricter(manifest, catalog)）；v1 不做物理删除。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0050-database-data-planes-demo-prod-sync.md
 */
import type { NaturalKey, TableClassification, TableSpec, WriteMode } from './types.ts'

const nk = (...columns: string[]): NaturalKey => ({ columns })

/**
 * 37 张当前业务表的策略矩阵（与 `walnut_pg` 实测表清单对账；测试会机械校验覆盖）。
 * `demoToProd` / `prodToDemo` 缺省 = 该方向不允许；`classification` 仅作审计/文档用途。
 */
export const TABLE_CATALOG: Readonly<Record<string, TableSpec>> = {
  // ── 系统参考（仓 / Demo 权威）──
  app_setting: {
    classification: 'reference',
    note: '通用产品/UI 配置（策略键已迁 Policy Center）',
    demoToProd: 'upsert',
    naturalKeys: [nk('setting_key')],
  },
  sys_dict_type: {
    classification: 'reference',
    note: '字典类型',
    demoToProd: 'upsert',
    naturalKeys: [nk('type')],
  },
  sys_dict_data: {
    classification: 'reference',
    note: '字典值（FK type_id）',
    demoToProd: 'upsert',
  },
  sys_lang: {
    classification: 'reference',
    note: '语言清单',
    demoToProd: 'upsert',
    naturalKeys: [nk('lang')],
  },
  sys_locale: {
    classification: 'reference',
    note: '语言包（FK lang_id）',
    demoToProd: 'upsert',
    naturalKeys: [nk('lang_id', 'key')],
  },
  sys_menu: {
    classification: 'reference',
    note: '菜单 / 权限点（自引用 pid）',
    demoToProd: 'upsert',
    // 与最终唯一索引对齐：name / permission 各自全局唯一（null 值不参与比较）
    naturalKeys: [nk('name'), nk('permission')],
  },

  // ── 共享：参考/演示 + 运行态扩展 ──
  sys_role: {
    classification: 'shared',
    note: 'Demo 角色 upsert；Prod 自定义角色只 insert 到 Demo（不覆盖模板）',
    demoToProd: 'upsert',
    prodToDemo: 'insert',
    naturalKeys: [nk('role_name')],
  },
  sys_role_menu: {
    classification: 'shared',
    note: '角色-菜单 junction：只补缺，不回收/不撤销',
    demoToProd: 'insert',
    prodToDemo: 'insert',
  },
  sys_dept: {
    classification: 'shared',
    note: 'Demo 组织 upsert；Prod 真实部门 insert 到 Demo；自引用 parent_id',
    demoToProd: 'upsert',
    prodToDemo: 'insert',
    naturalKeys: [nk('dept_code')],
  },
  sys_post: {
    classification: 'shared',
    note: 'Demo 岗位 upsert；Prod 岗位 insert 到 Demo',
    demoToProd: 'upsert',
    prodToDemo: 'insert',
    naturalKeys: [nk('post_code')],
  },
  sys_employee: {
    classification: 'shared',
    note: 'Demo 员工 upsert；Prod 员工 insert 到 Demo（strict 下脱敏姓名）',
    demoToProd: 'upsert',
    prodToDemo: 'insert',
    naturalKeys: [nk('employee_no'), nk('user_id')],
  },
  sys_user: {
    classification: 'shared',
    note: 'Demo 固定 ID 账号 upsert；Prod 真实用户 upsert 回 Demo；两侧不触碰对方 ID；user_name 冲突保护',
    demoToProd: 'upsert',
    prodToDemo: 'upsert',
    naturalKeys: [nk('user_name')],
  },
  sys_user_role: {
    classification: 'shared',
    note: '用户-角色 junction：只补缺',
    demoToProd: 'insert',
    prodToDemo: 'insert',
  },
  sys_role_dept: {
    classification: 'shared',
    note: '角色-部门数据范围 junction：只补缺（仅 demo/自定义角色）',
    demoToProd: 'insert',
    prodToDemo: 'insert',
  },
  sys_user_preference: {
    classification: 'shared',
    note: '用户 UI 偏好（非敏感），Demo 模板 / Prod 运行态均可 upsert',
    demoToProd: 'upsert',
    prodToDemo: 'upsert',
    naturalKeys: [nk('user_id')],
  },
  sys_device: {
    classification: 'shared',
    note: 'Demo 固定 ID 演示设备 upsert；Prod 真实设备 upsert 回 Demo；device_id/device_name 冲突保护',
    demoToProd: 'upsert',
    prodToDemo: 'upsert',
    naturalKeys: [nk('device_id'), nk('device_name')],
  },
  sys_user_device: {
    classification: 'shared',
    note: '用户-设备关系：Demo 固定 ID / Prod 真实关系 upsert；FK → sys_user / sys_device',
    demoToProd: 'upsert',
    prodToDemo: 'upsert',
    naturalKeys: [nk('user_id', 'device_id')],
  },
  app_monitor_user: {
    classification: 'shared',
    note: '在线监控：Demo 模板 append-only；Prod 回灌 upsert（活跃时间）',
    demoToProd: 'append',
    prodToDemo: 'upsert',
    naturalKeys: [nk('visitor_id')],
  },
  sys_log_auth: {
    classification: 'shared',
    note: '登录日志：append-only（只插缺失 id，永不覆盖已有日志）',
    demoToProd: 'append',
    prodToDemo: 'append',
    sinceColumn: 'authenticated_at',
  },
  sys_log_operate: {
    classification: 'shared',
    note: '操作日志：append-only；Prod→Demo 可按 operated_at 增量',
    demoToProd: 'append',
    prodToDemo: 'append',
    sinceColumn: 'operated_at',
  },
  app_error: {
    classification: 'shared',
    note: '错误日志：append-only；Prod→Demo 可按 created_at 增量',
    demoToProd: 'append',
    prodToDemo: 'append',
    sinceColumn: 'created_at',
  },

  // ── 纯演示模板 ──
  app_demo: {
    classification: 'demo-template',
    note: '演示 CRUD 表（Demo 权威）',
    demoToProd: 'upsert',
    naturalKeys: [nk('demo_string'), nk('demo_phone_number')],
  },

  // ── 环境私有（不自动跨环境）──
  auth_client_policy: {
    classification: 'env-private',
    note: '认证客户端策略配置（环境/运维权威；Policy Center / 迁移管理）',
  },
  sys_deleted: {
    classification: 'env-private',
    note: '删除审计（含被删原始内容，可能 PII）；不跨环境',
  },
  sys_policy_mode: {
    classification: 'env-private',
    note: 'Policy Center 模式（运行配置）',
  },
  sys_policy_revision: {
    classification: 'env-private',
    note: 'Policy Center 修订审计（含操作者）',
  },
  sys_policy_value: {
    classification: 'env-private',
    note: 'Policy Center 策略值（运行配置）',
  },
  sys_user_lock: {
    classification: 'env-private',
    note: '锁定状态 + 口令哈希（凭据派生）；不跨环境',
  },

  // ── 凭据 / 密钥 / 会话（绝对禁止跨环境）──
  app_key: { classification: 'secret', note: 'RSA/AES 密钥材料；每环境独立现生成' },
  auth_device_key: { classification: 'secret', note: '设备密钥' },
  auth_refresh_token: { classification: 'secret', note: 'refresh token 密文 + 会话态；环境绑定' },
  sys_user_identity: {
    classification: 'secret',
    note: 'OPAQUE 口令凭证 / 登录标识密文；绑定本环境 AUTH_OPAQUE_SECRET',
  },
  sys_user_mfa: { classification: 'secret', note: 'MFA 密文 / WebAuthn 凭据' },
  sys_user_oauth: { classification: 'secret', note: 'OAuth 绑定' },
  sys_user_wechat: { classification: 'secret', note: '微信 openid/unionid 绑定' },

  // ── 大资产 / schema 账本 ──
  shared_area: {
    classification: 'large-asset',
    note: '66 万行行政区划；走独立发行资产通道，不进数据平面',
  },
  migrations: {
    classification: 'schema',
    note: 'TypeORM 迁移账本；只由 migration:run 写',
  },
}

/** 已知表名（排序）。 */
export const KNOWN_TABLES: readonly string[] = Object.keys(TABLE_CATALOG).sort()

export function tableSpec(table: string): TableSpec | undefined {
  return TABLE_CATALOG[table]
}

export function isKnownTable(table: string): boolean {
  return Object.hasOwn(TABLE_CATALOG, table)
}

/**
 * 新表（catalog 外）是否像敏感/环境私有/基础设施表 —— 命中即拒绝自动建表/同步。
 * 宁可误拒（人工登记进 catalog），不可把凭据/密钥/策略/审计表默认带到另一个环境。
 */
export const UNCLASSIFIED_TABLE_DENY_PATTERN =
  /(^|_)(identity|identities|mfa|otp|totp|oauth|oauths|wechat|openid|unionid|token|tokens|refresh|secret|secrets|key|keys|credential|credentials|password|passwd|pwd|policy|policies|migration|migrations|deleted|area|areas|lock|locks|session|sessions|audit|audits|private|privates|webhook|webhooks|apikey|api_key)(_|$)/i

export function isUnsafeNewTableName(table: string): boolean {
  if (!/^[a-z][a-z0-9_]*$/.test(table)) return true
  return UNCLASSIFIED_TABLE_DENY_PATTERN.test(table)
}

/** Demo→Prod 是否允许该表（已知表按 catalog，新表按可加性路径）。 */
export function demoToProdMode(table: string): WriteMode | undefined {
  return TABLE_CATALOG[table]?.demoToProd
}

export function prodToDemoMode(table: string): WriteMode | undefined {
  return TABLE_CATALOG[table]?.prodToDemo
}

/** 已知 catalog 表在指定方向允许的表名（排序）。 */
export function tablesForDirection(direction: 'demo-to-prod' | 'prod-to-demo'): string[] {
  return KNOWN_TABLES.filter((table) =>
    direction === 'demo-to-prod'
      ? demoToProdMode(table) !== undefined
      : prodToDemoMode(table) !== undefined,
  )
}

export function naturalKeysOf(table: string): readonly NaturalKey[] {
  return TABLE_CATALOG[table]?.naturalKeys ?? []
}

/** 表在报告/文档里的中文分类标签。 */
export const CLASSIFICATION_LABEL: Record<TableClassification | 'unclassified-new-table', string> =
  {
    reference: '系统参考',
    'demo-template': '演示模板',
    runtime: '运行态',
    shared: '共享（按行/ID 分权威）',
    'env-private': '环境私有',
    secret: '凭据/密钥（禁止跨环境）',
    'large-asset': '大资产（独立通道）',
    schema: 'schema 账本',
    'unclassified-new-table': '未登记新表（可加性）',
  }

/** 自然键冲突明细里的可读名称。 */
export function naturalKeyLabel(table: string, key: NaturalKey): string {
  return `${table}(${key.columns.join(',')})`
}
