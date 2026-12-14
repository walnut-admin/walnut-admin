/**
 * UI 层的 **表单项校验座位契约**（`@walnut/ui/form-item`）。
 *
 * ## 它解决什么
 *
 * IconPicker / VerifyCode 需要在**程序化改值**后主动触发当前表单项的校验（选完图标 / 输完
 * 验证码，红色错误要立即消失）。naive-ui 的 `useFormItem` 能拿到 `nTriggerFormInput`，但它
 * 在 setup 里会 `provide(formItemInjectionKey, null)` **截断继承** —— disabled / status / size
 * 的上下文也随之丢失，组件只能手动转发这些值。换成这个座位后，继承自然恢复，只补「触发校验」
 */

import type { InjectionKey } from 'vue'
import { inject } from 'vue'

/** 校验触发时机，与 naive-ui `FormItemRule.trigger` 的取值同口径。 */
export type UiFormItemTrigger = 'input' | 'change' | 'blur' | 'focus'

/** 宿主 FormItem 暴露给字段组件的校验能力。 */
export interface UiFormItemSeat {
  triggerValidate: (trigger?: UiFormItemTrigger) => void
  restoreValidation: () => void
}

/** 座位注入键（Symbol：跨包共享同一个 key，宿主与包层都从本模块 import）。 */
export const UI_FORM_ITEM_SEAT: InjectionKey<UiFormItemSeat> = Symbol('walnut-ui-form-item-seat')

/**
 * 取当前表单项的校验座位（**只能在 setup 里调用**）。
 *
 * 未被 FormItem 包住时返回 `null` —— 组件照常工作，只是不主动触发校验。
 */
export function useUiFormItem(): UiFormItemSeat | null {
  return inject(UI_FORM_ITEM_SEAT, null)
}
