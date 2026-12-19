import type { ValueOf } from 'easy-fns-ts'
import { WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { RequestHeaders as RequestHeadersContract } from '@walnut/contract/http'
import { Locale as LocaleContract } from '@walnut/contract/i18n'
import { colorModeConst, CVDConst, layoutModeConst } from '@walnut/contract/preference'
import { Role } from '@walnut/contract/role'
import { WalnutAdminConstAppSettingScopeType } from '@walnut/contract/setting'
import { LockModeConst } from '@walnut/contract/user-lock'

// 本文件是 admin 的本地词汇层：wire 值集的真源在 @walnut/contract，
// 这里用 `AppConst*` 命名重新导出（视图侧只认这套名字）。不要整批改直连。
// 仅 admin 自己的值（断点 / 折叠模式等）在这里定义。

// UI 断点桶（不是 wire 设备类型；server 的 DeviceTypeConst 是另一套值集）
export const AppConstBreakpoint = {
  MOBILE: 'mobile',
  TABLET: 'tablet',
  LAPTOP: 'laptop',
  DESKTOP: 'desktop',
} as const

export type ValueOfAppConstBreakpoint = ValueOf<typeof AppConstBreakpoint>

export const AppConstLocale = {
  EN_US: LocaleContract.en_US,
  ZH_CN: LocaleContract.zh_CN,
} as const

export type ValueOfAppConstLocale = ValueOf<typeof AppConstLocale>

export const AppConstCollapseMode = {
  ICON: 'icon',
  BAR: 'bar',
  ARROW_CIRCLE: 'arrow-circle',
  BUTTON: 'button',
} as const

export type ValueOfAppConstCollapseMode = ValueOf<typeof AppConstCollapseMode>

// 偏好 / 锁模式的 wire 值集已上收 @walnut/contract；同名 re-export 保住既有视图 import
export const AppConstLayoutMode = layoutModeConst

export type ValueOfAppConstLayoutMode = ValueOf<typeof AppConstLayoutMode>

export const AppConstLockMode = LockModeConst

export type ValueOfAppConstLockMode = ValueOf<typeof AppConstLockMode>

// 作用域值集上收 @walnut/contract/setting；`SCOPE` 是 admin 视图面既有键名，
// 值取 contract 的 `LOCAL`（即 wire 的 `scope`，C0/ 已统一）
export const AppConstBasicMode = {
  GLOBAL: WalnutAdminConstAppSettingScopeType.GLOBAL,
  SCOPE: WalnutAdminConstAppSettingScopeType.LOCAL,
} as const

export type ValueOfAppConstBasicMode = ValueOf<typeof AppConstBasicMode>

export const AppConstColorMode = colorModeConst

export type ValueOfAppConstColorMode = ValueOf<typeof AppConstColorMode>

export const AppConstCVD = CVDConst

export type ValueOfAppCVD = ValueOf<typeof AppConstCVD>

export const AppConstRoles = Role

export type ValueOfAppConstRoles = ValueOf<typeof AppConstRoles>

export const AppConstRequestHeaders = {
  AUTHORIZATION: RequestHeadersContract.AUTHORIZATION,
  LANGUAGE: RequestHeadersContract.LANGUAGE,
  FINGERPRINT: RequestHeadersContract.FINGERPRINT,
  SIGN: RequestHeadersContract.SIGN,
  SIGN_VERSION: RequestHeadersContract.SIGN_VERSION,
  TIMESTAMP: RequestHeadersContract.TIMESTAMP,
  NONCE: RequestHeadersContract.NONCE,
  // 多端身份声明：header 名与 server/client 同一份 contract 常量
  CLIENT_TYPE: WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE,
} as const

export type ValueOfAppConstRequestHeaders = ValueOf<typeof AppConstRequestHeaders>
