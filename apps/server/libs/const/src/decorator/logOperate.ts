import type { ValueOf } from 'easy-fns-ts'

// C5：操作动作 / 操作类型两组 wire 值集已上收 `@walnut/contract/audit`；
// 本文件保留 server-only 的操作标题映射（`WalnutAdminConstDecoratorLogOperateTitle`，
// 中文展示文案，不跨端 —— admin 显示走字典 `sys_action_type` / `sys_operate_type`）。

export {
  type IWalnutAdminConstDecoratorLogOperateAction,
  type IWalnutAdminConstDecoratorLogOperateType,
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut/contract/audit'

export const WalnutAdminConstDecoratorLogOperateTitle = {
  USER: '用户',
  ROLE: '角色',
  MENU: '菜单',
  LANG: '语言',
  LOCALE: '国际化',
  DELETED: '软删除',
  DICT_TYPE: '字典类型',
  DICT_DATA: '字典数据',
  DEPT: '部门',
  POST: '岗位',
  EMPLOYEE: '职工',
  LOG_OPERATE: '操作日志',
  LOG_AUTH: '登录/注册日志',
  DEVICE: '设备',
  AUTH_CLIENT_POLICY: '认证端策略',

  APP_SETTING: '应用设置',
  APP_CACHE: '应用缓存',
  APP_DEMO: '实例',

  APP_LOGGER: '应用日志',
  APP_MONITOR_USER: '用户监控',

  LOCK: '上锁',
  UNLOCK: '解锁',

  USER_PREFERENCE: '用户偏好',
  USER_PROFILE: '用户个人信息',

  AUTH_OPAQUE: 'OPAQUE 认证',
} as const

export type IWalnutAdminConstDecoratorLogOperateTitle = ValueOf<
  typeof WalnutAdminConstDecoratorLogOperateTitle
>
