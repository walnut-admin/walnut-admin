import type { Router } from 'vue-router'
import { mainoutConst } from '@/router/routes/mainout'
import { readDeviceBlockState } from '@/utils/http/business/error-flow-state'

/**
 * 40606 / 40607 设备页守卫：设备锁定/封禁期间任何导航都落回专用设备页。
 * 必须拦 `Signout` 自身 ~200ms 后的 `/auth` 跳转（否则登录页覆盖设备页 → 可重试循环），
 * 也防止地址栏/前进后退绕过。放行：目标即设备页，或调用方已清状态（重新检测/退出登录先清）。
 */
export function createDeviceBlockGuard(router: Router) {
  router.beforeEach((to) => {
    const state = readDeviceBlockState()
    if (state === null) return true

    const targetName =
      state.page === 'device-blocked'
        ? mainoutConst.deviceBlocked.name
        : mainoutConst.deviceLocked.name
    if (to.name === targetName) return true

    return { name: targetName, replace: true }
  })
}
