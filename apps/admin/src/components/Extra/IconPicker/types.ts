import type { ICompIconPickerProps } from '@walnut/ui-composite/components/IconPicker/index'

/**
 * 组件本体已迁 `@walnut/ui-composite`，admin 只保留注入 `virtual:icon/*` 的薄适配器。
 * `icons` / `sets` 由适配器注入，schema 作者（Form 的 `'Extra:IconPicker'`）无感知。
 */
export type ICompExtraIconPickerProps = Omit<ICompIconPickerProps, 'icons' | 'sets'>
