/**
 * UI 层的 **语言座位契约**（当前语言码的唯一通道）。
 *
 * ## 它解决什么
 *
 * Vendor 封装需要知道宿主当前语言：ECharts 用它选内置语言包（`EN` / `ZH`）、Tinymce 用它
 * 选 `language`、CodeMirror 用它决定是否挂中文词条。原实现分别读 admin 的
 * `@/store/modules/app/app-locale` 与 `@/const/app`（`AppConstLocale`）—— 那是宿主状态。
 * 现在改成 inject 座位：宿主在 bootstrap 里 `app.provide(UI_LOCALE_SEAT, { locale: () => … })`，
 * 包层用 `useUiLocale()` 取值。
 *
 * ## 值的口径
 *
 * 返回的是**宿主的语言码原值**（本仓为 `zh_CN` / `en_US`，与 `@walnut/contract` 的
 * `Locale` 同一套 wire 值），不是 BCP-47 的连字符形式 —— 包层只做透传与拆分，
 * 不替宿主归一化（ECharts 的 `split('_')`、Tinymce 的 `language` 都依赖这个形态）。
 *
 * ## 为什么 fallback 是 `en_US`
 *
 * 座位没 provide 时（第二个消费方、单元测试、storybook）没宿主语言可用；`en_US` 是 admin 与
 * contract 的默认语言，也是各三方库的英文兜底。组件照常渲染，只是不跟随宿主切换语言。
 *
 * 契约与 `accessibility.ts` 同形：座位住在 base（最低层，上层都能 import），
 * `locale` 收 `MaybeRefOrGetter<string>`，宿主传 getter 即可保持响应式。
 */

import type { ComputedRef, InjectionKey, MaybeRefOrGetter } from 'vue'
import { computed, inject, toValue } from 'vue'

/** 宿主提供的语言座位。 */
export interface UiLocaleSeat {
  /** 当前语言码（宿主原值，本仓为 `zh_CN` / `en_US`）；可以是值、ref 或 getter。 */
  locale?: MaybeRefOrGetter<string>
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_LOCALE_SEAT: InjectionKey<UiLocaleSeat> = Symbol('walnut-ui-locale-seat')

/** 未 provide 时的兜底：与 admin / contract 的默认语言一致。 */
const FALLBACK_LOCALE = 'en_US'

/**
 * 取宿主当前的语言码（**只能在 setup 里调用**）。
 *
 * 未 provide 座位（或座位没给 `locale`）时恒为 `en_US` —— 这是包在第二个消费方里
 * 也能独立运行的最小保证。
 */
export function useUiLocale(): ComputedRef<string> {
  const seat = inject(UI_LOCALE_SEAT, null)

  return computed(() => {
    const locale = seat?.locale
    return locale === undefined ? FALLBACK_LOCALE : toValue(locale)
  })
}
