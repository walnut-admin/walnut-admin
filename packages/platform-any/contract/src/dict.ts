/**
 * 字典契约（C7：字典对齐）。
 *
 * 两块内容：
 * - **字典类型名**：`sys_dict_type.type` 的封闭全集（14 个）。字典**数据行**仍走
 *   DB / 字典通道交付（`apps/server/db/seed/sys_dict_data.json`），这里只上收名字，
 *   让 admin 的 `dictType` 消费点不再手抄字符串（改一个字母 = 列上永远取不到标签）。
 * - **字典布尔值协议**：`sys_shared_status` 的 seed 值是字符串 `'true'` / `'false'`
 *   （不是 JS 布尔）。`@walnut/hoc/valueCodec` 的 boolean 适配、Dict / DictLabel 的
 *   选项映射、以及表格布尔列的筛选（`@walnut/utils` 的 `list-filters` 模块）都依赖这套
 *   字面量，上收后两端同源。
 *
 * 语义枚举型 4 张字典（`sys_auth_type` / `sys_action_type` / `sys_operate_type` /
 * `app_cache_type`）的**值集**不在本模块，而在对应领域模块（`audit.ts` / `cache.ts`）——
 * 值来自 server 的 wire 枚举真源；`tooling/scripts/src/ci/check-seed.ts` 的字典 parity
 * 按「字典 data 值集 ⇄ contract 值集」全等核对。展示型字典（`gbt_*` 等）不纳管值集。
 *
 * 形态纪律同 permissions.ts：`as const` 嵌套对象 + `ValueOf` 派生联合，无 enum 无函数。
 */

import type { ValueOf } from 'easy-fns-ts'

/** `sys_dict_type.type` 的 14 个类型名（与 seed `sys_dict_type.json` 逐字一致） */
export const DictTypeNameConst = {
  /** 通用状态（启用 / 禁用）：值协议见下面的 `DictBooleanValueConst` */
  SYS_SHARED_STATUS: 'sys_shared_status',
  /** 通用是否成功（成功 / 失败） */
  SYS_SHARED_SUCCESS: 'sys_shared_success',
  /** UI tag 风格（primary / info / success / warning / error） */
  SYS_TYPE: 'sys_type',

  /** 操作日志动作（`sys_log_operate.action_type`） */
  SYS_ACTION_TYPE: 'sys_action_type',
  /** 操作日志类型（`sys_log_operate.operation`） */
  SYS_OPERATE_TYPE: 'sys_operate_type',
  /** 登录 / 注册认证类型（`sys_log_auth.type`） */
  SYS_AUTH_TYPE: 'sys_auth_type',

  /** App 设置类型（`sys_setting.setting_type`） */
  APP_SETTING_TYPE: 'app_setting_type',
  /** App 缓存分类（`app_monitor_cache.type`） */
  APP_CACHE_TYPE: 'app_cache_type',

  /** GB/T 性别 */
  GBT_SEX: 'gbt_sex',
  /** GB/T 民族 */
  GBT_NATION: 'gbt_nation',
  /** GB/T 学历 */
  GBT_EDU: 'gbt_edu',
  /** GB/T 健康状况 */
  GBT_HEALTH_1: 'gbt_health_1',
  /** GB/T 婚姻状况 */
  GBT_MARRIAGE: 'gbt_marriage',
  /** GB/T 从业状况 */
  GBT_EMPLOY: 'gbt_employ',
} as const

export type DictTypeNameConstType = ValueOf<typeof DictTypeNameConst>

/**
 * 字典布尔值协议（`sys_shared_status` 的 seed 值）。
 *
 * 字典值是**字符串**而非 JS 布尔：`@walnut/hoc/valueCodec` 在 `valueType: 'boolean'`
 * 时与 `'true'` / `'false'` 互转（Dict / DictLabel 的匹配同样走这套转换）；表格布尔列
 * 筛选也按下发值裁决 eq（`libs/repository` 的 `pg-column-op.ts`）。改这套字面量等于改
 * wire 协议，别改。
 */
export const DictBooleanValueConst = {
  TRUE: 'true',
  FALSE: 'false',
} as const

export type DictBooleanValueConstType = ValueOf<typeof DictBooleanValueConst>
