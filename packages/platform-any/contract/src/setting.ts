/**
 * App setting constants — shared between frontend and backend.
 *
 * 三块内容：
 * - force-quit surface：`WalnutAdminConstAppSettingForceQuitStrategy` /
 *   `IWalnutAdminConstAppSettingForceQuit` 是前后端共用的 reason → strategy 映射：
 *   server 侧以它作为 force-quit 配置的默认值与出参类型（cache.appSettings），
 *   admin 侧 socket 的 `force:quit` 事件按该策略值决定退出交互（倒计时弹窗 / 立即
 *   登出 / 手动倒计时，apps/admin/src/socket/index.ts）。两侧同源，改值集必须同时
 *   考虑这两处消费。
 * - 设置类型（3 值）/ 作用域（2 值）：C5 从 server `libs/const/src/app/setting.ts`
 *   上收，是 `sys_setting.setting_type` / `mode` 的 wire 值集（seed 与 admin 运行时
 *   同源消费）。作用域值在 C0（D2）已统一为 `scope`，本模块保持该值。
 * - setting key 字面量（`app.global.ipBlackList` …）是实现细节，留在 server。
 */

import type { ValueOf } from 'easy-fns-ts'

/** Force quit strategy for a user whose credential / session is invalidated */
export const WalnutAdminConstAppSettingForceQuitStrategy = {
  FORCE_COUNTDOWN_MODAL: 'FORCE_COUNTDOWN_MODAL',
  MANUAL_COUNTDOWN_MODAL: 'MANUAL_COUNTDOWN_MODAL',
  FORCE_IMMEDIATE_SIGNOUT: 'FORCE_IMMEDIATE_SIGNOUT',
} as const

export type IWalnutAdminConstAppSettingForceQuitStrategy = ValueOf<
  typeof WalnutAdminConstAppSettingForceQuitStrategy
>

/**
 * App 设置作用域（`sys_setting.mode`）：`global` 全局共享，`scope` 按作用域键解析。
 * C0（D2）已把运行时的 `local` 统一为 `scope` —— 该值是真源，别改回。
 */
export const WalnutAdminConstAppSettingScopeType = {
  GLOBAL: 'global',
  LOCAL: 'scope',
} as const

export type IWalnutAdminConstAppSettingScopeType = ValueOf<
  typeof WalnutAdminConstAppSettingScopeType
>

/** App 设置类型（`sys_setting.setting_type`）：认证 / 全局 / 功能开关三档 */
export const WalnutAdminConstAppSettingType = {
  AUTH: 'auth',
  GLOBAL: 'global',
  FUNCTIONAL: 'functional',
} as const

export type IWalnutAdminConstAppSettingType = ValueOf<typeof WalnutAdminConstAppSettingType>

/** Force quit setting keys — every reason maps to a strategy */
export interface IWalnutAdminConstAppSettingForceQuit {
  updatePass: IWalnutAdminConstAppSettingForceQuitStrategy
  resetPass: IWalnutAdminConstAppSettingForceQuitStrategy
  updateEmail: IWalnutAdminConstAppSettingForceQuitStrategy
  updatePhoneNumber: IWalnutAdminConstAppSettingForceQuitStrategy
  forceQuitOnline: IWalnutAdminConstAppSettingForceQuitStrategy
  forceQuitOffline: IWalnutAdminConstAppSettingForceQuitStrategy
  currentRoleBanned: IWalnutAdminConstAppSettingForceQuitStrategy
  currentUserBanned: IWalnutAdminConstAppSettingForceQuitStrategy
  deviceBanned: IWalnutAdminConstAppSettingForceQuitStrategy
  deviceHighRisk: IWalnutAdminConstAppSettingForceQuitStrategy
  versionUpgrade: IWalnutAdminConstAppSettingForceQuitStrategy
  userKickOther: IWalnutAdminConstAppSettingForceQuitStrategy
}
