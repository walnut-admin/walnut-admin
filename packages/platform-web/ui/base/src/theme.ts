/**
 * UI 层的 **主题座位契约**（`isDark` 的唯一通道）。
 *
 * ## 它解决什么
 *
 * plugin 层的 Vendor 封装（Mindmap / CodeMirror / ECharts / Tinymce …）原先直接 import
 * admin 的 `@/hooks/app/useAppDark` —— 那是宿主能力，包边界（`hoist: false`）解析不到，
 * 第二个消费方也无处接线。现在改成 inject 座位：宿主在 bootstrap 里
 * `app.provide(UI_THEME_SEAT, { isDark: () => … })`，包层用 `useUiDarkMode()` 取值。
 */

import type { ComputedRef, InjectionKey, MaybeRefOrGetter } from 'vue'
import { computed, inject, toValue } from 'vue'

/** 宿主提供的主题座位。 */
export interface UiThemeSeat {
  /** 当前是否处于暗色主题；可以是值、ref 或 getter（宿主 store / computed 传 getter 即可保持响应式）。 */
  isDark?: MaybeRefOrGetter<boolean>
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_THEME_SEAT: InjectionKey<UiThemeSeat> = Symbol('walnut-ui-theme-seat')

/**
 * 取宿主的暗色主题状态（**只能在 setup 里调用**）。
 *
 * 未 provide 座位（或座位没给 `isDark`）时恒为 `false`（亮色）—— 这是包在第二个消费方里
 * 也能独立运行的最小保证。
 */
export function useUiDarkMode(): ComputedRef<boolean> {
  const seat = inject(UI_THEME_SEAT, null)

  return computed(() => {
    const isDark = seat?.isDark
    return isDark === undefined ? false : toValue(isDark)
  })
}
