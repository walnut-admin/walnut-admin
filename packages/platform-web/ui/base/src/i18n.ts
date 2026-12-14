/**
 * UI 层的 **i18n 座位契约**（唯一通道）。
 *
 * ## 它解决什么
 *
 * 包层**不允许**模板里的 `$t` 插值（那是 Vue I18n 对 `ComponentCustomProperties` 的模块增强，
 * 会把「宿主必须装 Vue I18n 且开着 globalInjection」变成隐式契约，也让包层的类型探针失效）。
 * 跨包边界一律走 props；**包内共享文案**（例如 composite 里父组件把一段文案传给子组件）
 * 走这里：宿主在 bootstrap 里 `app.provide(UI_I18N_SEAT, { t: (key, params) => … })`，
 */

import type { InjectionKey } from 'vue'
import { inject } from 'vue'

/**
 * 宿主提供的翻译座位。
 *
 * `params` 是插值参数（例如倒计时文案的 `{ delay }`）；`fallback` 是包内共享的默认文案：
 * 宿主没有对应 key（或没 provide 座位）时**不崩、不猜语言**，直接回退到它；连它也没有时
 * 回退到 key 本身。
 */
export interface UiI18nSeat {
  t: (key: string, params?: Record<string, unknown>, fallback?: string) => string
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_I18N_SEAT: InjectionKey<UiI18nSeat> = Symbol('walnut-ui-i18n-seat')

/** 未 provide 时的兜底：`fallback` 优先，其次 key —— 返回可读文本，不抛错。 */
const identityTranslate: UiI18nSeat['t'] = (key, _params, fallback) => fallback ?? key

/**
 * 取宿主的翻译函数（**只能在 setup 里调用**）。
 *
 * 未 provide 座位时返回 identity fallback，因此包在第二个消费方里也能独立运行 ——
 * 这是「包不是自包含的」这一问题在 i18n 面的最小修复。
 */
export function useUiT(): UiI18nSeat['t'] {
  return inject(UI_I18N_SEAT, null)?.t ?? identityTranslate
}
