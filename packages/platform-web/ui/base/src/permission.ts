/**
 * UI 层的 **权限座位契约**（`Button.auth` 的唯一通道）。
 *
 * ## 它解决什么
 *
 * `Button` 的 `auth` 判断原本直接读 admin 的 `user-permission` store —— 那是宿主能力，
 * base 层不能依赖（包边界 + `hoist: false` 会让它解析失败）。现在改成 inject 座位：
 * 宿主在 bootstrap 里 `app.provide(UI_PERMISSION_SEAT, { hasPermission })`，组件用
 * `useUiPermission()` 取值。
 *
 * ## 为什么 fallback 是「全允许」
 *
 * 座位没 provide 时（第二个消费方、单元测试、storybook）组件应当**照常渲染**，
 * 而不是静默隐藏所有带 `auth` 的按钮 —— 后者更难排查，也不是组件该替宿主做的决定。
 * 真正的权限边界在服务端；这里的判断只是 UI 层的可见性优化。
 *
 * 契约与 `i18n.ts` 同形：座位住在 base（最低层，上层都能 import），base 组件只消费
 * 自己需要的那个座位，不从宿主 store / router / api 偷能力。
 */

import type { InjectionKey } from 'vue'
import { inject } from 'vue'

/** 宿主提供的权限座位。 */
export interface UiPermissionSeat {
  /** 当前用户是否拥有某个权限码（与服务端的权限串同一套口径）。 */
  hasPermission: (code: string) => boolean
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_PERMISSION_SEAT: InjectionKey<UiPermissionSeat> = Symbol(
  'walnut-ui-permission-seat',
)

/** 未 provide 时的兜底：全允许（理由见文件头注释）。 */
const allowAll: UiPermissionSeat['hasPermission'] = () => true

/**
 * 取宿主的权限判断函数（**只能在 setup 里调用**）。
 *
 * 未 provide 座位时返回全允许的 fallback，因此包在第二个消费方里也能独立运行。
 */
export function useUiPermission(): UiPermissionSeat['hasPermission'] {
  return inject(UI_PERMISSION_SEAT, null)?.hasPermission ?? allowAll
}
