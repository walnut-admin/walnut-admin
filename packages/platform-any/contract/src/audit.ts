/**
 * 审计 / 日志 wire 枚举契约（C5：wire 枚举上收）。
 *
 * 值集来源：`apps/server/libs/const/src/decorator/logAuth.ts`、
 * `logOperate.ts` 与 `libs/app-domain/src/logger/dto/logger.dto.ts`。
 *
 * 三组日志值都是**落库 / 展示协议**：
 * - 登录认证类型写进 `sys_log_auth.type`（CHECK `ck_sys_log_auth_type`）；
 * - 操作动作 / 操作类型写进 `sys_log_operate.action_type` / `operation`，并按
 */

import type { ValueOf } from 'easy-fns-ts'

/**
 * 登录 / 注册日志的认证类型（`@WalnutAdminDecoratorLogAuth(...)` 的实参）。
 *
 * 值 = OPAQUE / 扫码 / 本机桌面端一键登录 / OTP（含 email·phone 两个身份子类型）/
 * 三种 OAuth / 微信小程序（app realm）。落库前必须与 `sys_auth_type` 字典同步。
 */
export const WalnutAdminConstDecoratorLogAuthType = {
  OPAQUE: 'opaque',

  QR: 'qrcode',

  /** 本机桌面端一键登录（device intent） */
  DEVICE: 'device',

  OTP: 'otp',
  OTP_EMAIL: 'emailAddress',
  OTP_PHONE: 'phoneNumber',

  /**
   * 历史 app realm 账号密码登录（B4）的落库值；旧登录通道已硬切移除，
   * 仅保留用于读取 / 展示历史 `sys_log_auth.type='password'` 数据（同步 CHECK）。
   */
  APP_PASSWORD: 'password',

  OAUTH_GITHUB: 'github',
  OAUTH_GITEE: 'gitee',
  OAUTH_GOOGLE_FED_CM: 'googleFedCM',

  /** 微信小程序（app realm）登录 / 绑定 */
  WECHAT: 'wechat',
} as const

export type IWalnutAdminConstDecoratorLogAuthType = ValueOf<
  typeof WalnutAdminConstDecoratorLogAuthType
>

/**
 * 操作日志动作（`sys_log_operate.action_type`，字典 `sys_action_type`）。
 *
 * `AUTH` 由 OPAQUE 改密 / 清密路径真实写入（C0 起 AUTH 行标签依赖 C7 的 seed 补值）。
 */
export const WalnutAdminConstDecoratorLogOperateAction = {
  OTHER: 'OTHER',
  CREATE: 'CREATE',
  UPDATE: 'UPDATE',
  DELETE: 'DELETE',
  DELETE_MANY: 'DELETE_MANY',
  IMPORT: 'IMPORT',
  EXPORT: 'EXPORT',
  CLEAR: 'CLEAR',
  REFRESH: 'REFRESH',
  AUTH: 'AUTH',
} as const

export type IWalnutAdminConstDecoratorLogOperateAction = ValueOf<
  typeof WalnutAdminConstDecoratorLogOperateAction
>

/**
 * 操作日志类型（`sys_log_operate.operation`，`<module>.<operation>` 形态，字典
 * `sys_operate_type`）。
 */
export const WalnutAdminConstDecoratorLogOperateType = {
  DELETED_RECOVER: 'deleted.recover',

  APP_MONITOR_USER_FORCE_QUIT: 'appMonitorUser.forceQuit',

  USER_UPDATE_PASSWORD: 'user.updatePassword',
  USER_CLEAR_PASSWORD: 'user.clearPassword',

  DEVICE_LOCK: 'device.lock',
  DEVICE_UNLOCK: 'device.unlock',
  DEVICE_BAN: 'device.ban',
  DEVICE_UNBAN: 'device.unban',

  APP_SETTING_REFRESH_CACHE: 'appSetting.refreshCache',

  AUTH_OPAQUE_CHANGE_PASSWORD: 'auth.opaque.changePassword',

  /** 管理员重置某用户的锁屏（只解锁 + 清计次，不读不碰 hash） */
  USER_LOCK_RESET: 'user.lock.reset',
} as const

export type IWalnutAdminConstDecoratorLogOperateType = ValueOf<
  typeof WalnutAdminConstDecoratorLogOperateType
>

/**
 * 应用日志文件类型（`GET /app/logger/:logType/:fileName` 的路径参数与 list 筛选项）。
 * 只描述日志文件面（application / error），与上面的 DB 审计日志是不同存储。
 */
export const AppLoggerLogType = {
  APPLICATION: 'application',
  ERROR: 'error',
} as const

export type AppLoggerLogTypeType = ValueOf<typeof AppLoggerLogType>
