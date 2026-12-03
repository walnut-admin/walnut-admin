/**
 * UI 层的 **无障碍偏好座位契约**（`reducedMotion` 的唯一通道）。
 *
 * ## 它解决什么
 *
 * composite 的 `Scrollbar` 需要知道宿主的「减少动态效果」偏好来决定滚动行为
 * （`smooth` 还是 `instant`）。原先它直接读 `@walnut/client` 的共享媒体查询
 * （`prefers-reduced-motion`），但宿主的应用内偏好（服务端保存的
 * `accessibility.reducedMotion`）**不会写回媒体查询** —— 于是同一个设置下，
 * Scrollbar 按媒体查询走，tabs / ECharts / CSS 却按宿主 store 走，行为不一致。
 *
 * 现在改成 inject 座位：宿主在 bootstrap 里
 * `app.provide(UI_ACCESSIBILITY_SEAT, { reducedMotion: () => … })`，包层用
 * `useUiReducedMotion()` 取值；未 provide 时才回退到媒体查询。
 *
 * ## 为什么 fallback 是媒体查询
 *
 * 座位没 provide 时（第二个消费方、单元测试、storybook）没有宿主偏好可用，
 * 媒体查询是浏览器里唯一现成的系统级信号，也是改造前的行为 —— 组件不应因此
 * 变成「永远平滑滚动」。`useSharedPreferredReducedMotion` 本身是
 * `createSharedComposable`，多个消费者共享同一个监听，不额外增加开销。
 *
 * 契约与 `i18n.ts` / `permission.ts` 同形：座位住在 base（最低层，上层都能 import），
 * base 组件只消费自己需要的那个座位，不从宿主 store / router / api 偷能力。
 */

import type { ComputedRef, InjectionKey, MaybeRefOrGetter } from 'vue'
import { useSharedPreferredReducedMotion } from '@walnut/client/hooks/vueuse/usePreferredReducedMotion'
import { computed, inject, toValue } from 'vue'

/** 宿主提供的无障碍偏好座位。 */
export interface UiAccessibilitySeat {
  /** 是否启用「减少动态效果」；可以是值、ref 或 getter（宿主 store 的 getter 传 getter 即可保持响应式）。 */
  reducedMotion?: MaybeRefOrGetter<boolean>
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_ACCESSIBILITY_SEAT: InjectionKey<UiAccessibilitySeat> = Symbol(
  'walnut-ui-accessibility-seat',
)

/**
 * 取宿主的「减少动态效果」偏好（**只能在 setup 里调用**）。
 *
 * 未 provide 座位（或座位没给 `reducedMotion`）时回退到 `prefers-reduced-motion`
 * 媒体查询 —— 这是包在第二个消费方里也能独立运行的最小保证。
 */
export function useUiReducedMotion(): ComputedRef<boolean> {
  const seat = inject(UI_ACCESSIBILITY_SEAT, null)
  const mediaQuery = useSharedPreferredReducedMotion()

  return computed(() => {
    const reducedMotion = seat?.reducedMotion
    return reducedMotion === undefined ? mediaQuery.value : toValue(reducedMotion)
  })
}
