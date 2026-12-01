/**
 * 业务域 wire 枚举契约（C5：可迁档小枚举，D4）。
 *
 * 值集来源（server 真源逐字迁移，值零变更）：
 * - 部门 / 岗位 / 职工状态：`libs/system/src/{dept,post,employee}/*.const.ts`
 * - 字典标签类型：`libs/system/src/dict/dictData/dict-data.const.ts`
 * - 用户性别：`libs/identity/src/user/user.const.ts`（**数值** 0 / 1 / 2 / 9，
 *   GB 标准；字典值是字符串是历史形态，wire / DTO 面保持数值 —— D13 起由
 *   check-seed 的 `stringifiedNumber` 映射纳入字典 parity）
 * - 设备关联 / 设备类型：`libs/identity/src/user_device/dto/user_device.dto.ts`、
 *   `libs/list/src/device-geo.dto.ts`
 * - App key 状态：`libs/app-domain/src/key/key.const.ts`
 *
 * 这些枚举当前没有 admin 消费点（「可迁档」= 语义稳定、后续前端可直接引用），
 * 上收后 server 各 const 文件退化为 re-export 壳，避免下一轮再出现手抄。
 *
 * 形态纪律同 permissions.ts：`as const` 嵌套对象 + `ValueOf` 派生联合，无 enum 无函数。
 */

import type { ValueOf } from 'easy-fns-ts'

/** 部门状态（`sys_dept.status`，CHECK `ck_dept_status`） */
export const SysDeptStatusConst = {
  ENABLED: 'enabled',
  DISABLED: 'disabled',
} as const

export type ISysDeptStatus = ValueOf<typeof SysDeptStatusConst>

/** 岗位状态（`sys_post.status`，CHECK `ck_post_status`） */
export const SysPostStatusConst = {
  ENABLED: 'enabled',
  DISABLED: 'disabled',
} as const

export type ISysPostStatus = ValueOf<typeof SysPostStatusConst>

/**
 * 职工状态（`sys_employee.status`，CHECK `ck_employee_status`）：试用 / 在职 / 离职。
 * 状态是人事事实，不驱动账号生命周期（离职不删号、不自动解绑 sys_user）。
 */
export const SysEmployeeStatusConst = {
  PROBATION: 'probation',
  ACTIVE: 'active',
  RESIGNED: 'resigned',
} as const

export type ISysEmployeeStatus = ValueOf<typeof SysEmployeeStatusConst>

/** 字典标签展示类型（`sys_dict_data.tag_type`，Naive UI tag type 同形） */
export const SysDictDataTagTypeConst = {
  PRIMARY: 'primary',
  INFO: 'info',
  SUCCESS: 'success',
  WARNING: 'warning',
  ERROR: 'error',
} as const

export type SysDictDataTagTypeConstType = ValueOf<typeof SysDictDataTagTypeConst>

/**
 * 用户性别（`sys_user.gender`，CHECK `ck_user_gender`）—— **数值** 0 / 1 / 2 / 9。
 * 字典 `gbt_sex` 的值列是字符串 `'0'`…（历史形态），wire / DTO 面保持数值、不改型；
 * check-seed 的字典 parity 按 `stringifiedNumber` 显式映射（`String(v)`）后全等比对（D13）。
 */
export const SysUserGenderConst = {
  UNKNOWN: 0,
  MALE: 1,
  FEMALE: 2,
  UNDESCRIBED: 9,
} as const

export type SysUserGenderConstType = ValueOf<typeof SysUserGenderConst>

/** 设备关联类型（`sys_user_device.link_type`，CHECK `ck_device_link_type`） */
export const DeviceLinkConst = {
  USER: 'user',
  ADMIN: 'admin',
  SYSTEM: 'system',
} as const

export type IDeviceLinkConst = ValueOf<typeof DeviceLinkConst>

/** 设备类型（UA 派生，`sys_device.device_info.type`） */
export const DeviceTypeConst = {
  DESKTOP: 'desktop',
  MOBILE: 'mobile',
  TABLET: 'tablet',
  BOT: 'bot',
} as const

export type IDeviceTypeConst = ValueOf<typeof DeviceTypeConst>

/**
 * 设备 UA 派生信息 wire shape（`sys_device.device_info`，6 字段）。
 *
 * 刻意为纯 interface：contract 禁止拖 class-validator / swagger 进前端包，服务端带装饰器的
 * `SharedUserAgentDTO`（`libs/list/src/device-geo.dto.ts`）implements 它 —— 同
 * `IWalnutAdminMenuMeta` 先例。openapi 的 `SharedUserAgentDTOPartial` 由 server 类的装饰器
 * 反射生成，与这里的纯类型无关。
 */
export interface IWalnutAdminSharedUserAgent {
  os: string
  browser: string
  type: IDeviceTypeConst
  netType: string
  platform: string
  isp: string
}

/** App key 状态（`app_key.status`，CHECK `ck_app_key_status`） */
export const AppKeyStatusConst = {
  ACTIVE: 'ACTIVE',
  DEPRECATED: 'DEPRECATED',
  DISABLED: 'DISABLED',
} as const

export type AppKeyStatusConstType = ValueOf<typeof AppKeyStatusConst>
