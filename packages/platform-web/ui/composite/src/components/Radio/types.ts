import type { RadioGroupProps, RadioProps } from 'naive-ui'

import type { TypedValueType } from '@walnut/hoc/valueCodec'

/**
 * 公开类型：naive RadioGroup 的全部 props + 值语义三件（valueType / valueSeparator / multiple）。
 *
 * `value` 单独收成 `any`：它的类型由 `valueType` 决定（string / number / boolean / 数组），
 * naive 的 `string | number | boolean | null` 覆盖不了 `multiple` 与 `valueSeparator` 的形态。
 */
export interface ICompUIRadioProps extends /* @vue-ignore */ RadioGroupProps {
  value?: any
  multiple?: boolean
  valueType?: TypedValueType
  valueSeparator?: string
  options?: RadioProps[]
  button?: boolean
}
