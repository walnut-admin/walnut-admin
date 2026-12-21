import type { RouteLocationRaw } from 'vue-router'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'
import { AppRouter } from '@/router/index'
import { mainoutConst } from '@/router/routes/mainout'
import {
  clearDeviceBlockState,
  readDeviceBlockState,
  rememberDeviceBlockState,
  rememberLoginNotice,
} from './error-flow-state'
import {
  loginNoticeFromResolution,
  loginNoticeFromSessionEnd,
  resolveAdminError,
} from './error-presentation'

/**
 * 40606 / 40607 专用设备页（device-locked / device-blocked）的导航与状态。
 *
 * 页面本身是**静态公开路由**（`mainoutRoutes`，`_auth:false`）：设备封禁/锁定可能发生在
 * 未登录的登录请求上（DeviceGuard 在认证前拦截），也可能发生在已登录请求 / refresh 上；
 * 两条路径都必须能落到页面，并且刷新 `/device-blocked` 不能 404。
 */

export const DEVICE_PAGE_CODES = {
  'device-blocked': 40607,
  'device-locked': 40606,
} as const

const DEVICE_PAGE_PATHS: readonly string[] = [
  mainoutConst.deviceBlocked.path,
  mainoutConst.deviceLocked.path,
]

/** 站内路径是否已经是设备页（避免把设备页自己记成「重新检测」返回路径 / 反复 replace）。 */
export function isDevicePagePath(path: string | null | undefined): boolean {
  if (typeof path !== 'string' || path === '') return false
  return DEVICE_PAGE_PATHS.some((base) => path === base || path.startsWith(`${base}?`))
}

export interface ShowDevicePageInput {
  page: 'device-blocked' | 'device-locked'
  code: number
  msg?: string
  deviceIdMasked?: string | null
}

/**
 * 记录设备页状态并切到专用页：已在目标页则不再 replace（保留首次 returnTo，并发只跳一次）；
 * 切换前抓当前 fullPath 作「重新检测」返回路径并取消旧页在途请求；不自动重试/清会话。
 */
export async function showDevicePage(input: ShowDevicePageInput): Promise<void> {
  const target =
    input.page === 'device-blocked' ? mainoutConst.deviceBlocked : mainoutConst.deviceLocked
  const current = AppRouter.currentRoute.value
  const onTarget = current.name === target.name
  const previousReturnTo = readDeviceBlockState()?.returnTo ?? null

  rememberDeviceBlockState({
    page: input.page,
    code: input.code,
    msg: input.msg ?? '',
    returnTo: onTarget
      ? previousReturnTo
      : isDevicePagePath(current.fullPath)
        ? null
        : current.fullPath,
    deviceIdMasked: input.deviceIdMasked ?? null,
  })

  if (onTarget) return

  const fromPath = current.path
  await AppRouter.replace({ name: target.name, force: true })
  if (fromPath !== '' && !isDevicePagePath(fromPath)) removeCurrentPageRequests(fromPath)
}

/**
 * `device-locked` 的「重新检测」目标：回到被拦前的站内路径；缺省回首页（根路由会重定向到首页菜单）。
 * 调用方先读取本值再 `clearDeviceBlockState()`，否则设备页状态守卫会把导航拦回设备页。
 */
export function deviceLockedRetryLocation(): RouteLocationRaw {
  const returnTo = readDeviceBlockState()?.returnTo
  if (typeof returnTo === 'string' && returnTo !== '' && !isDevicePagePath(returnTo))
    return returnTo
  return { path: '/' }
}

/** 从设备封禁页「退出登录」→ 登录页一次性提示：本设备已被禁用（不要反复重登）。 */
export function rememberDeviceBlockedLogoutNotice(): void {
  rememberLoginNotice(
    loginNoticeFromSessionEnd(
      describeSessionEndNotice({ revokeReason: 'deviceBanned' }, 40102),
      'device-blocked',
    ),
  )
}

/** 从设备锁定页「退出登录」→ 登录页一次性提示：设备已被锁定（解锁后可再登录）。 */
export function rememberDeviceLockedLogoutNotice(): void {
  rememberLoginNotice(loginNoticeFromResolution(resolveAdminError(40606), 'device-locked'))
}

/** 设备页「退出登录」前清掉设备页状态（否则设备页守卫会把登录页拦回设备页）。 */
export function leaveDevicePage(): void {
  clearDeviceBlockState()
}
