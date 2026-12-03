import type { RadioGroupProps, RadioProps } from 'naive-ui'

import type { TypedValueType } from '@walnut/hoc/valueCodec'

/**
 * 公开类型：naive RadioGroup 的全部 props + 值语义两件（valueType / multiple）。
 *
 * `value` 单独收成 `any`：它的类型由 `valueType` 决定（string / number / boolean / 数组），
 * naive 的 `string | number | boolean | null` 覆盖不了 `multiple` 的形态。
 * 分隔符序列化（`'1,2'` ⇄ 数组）归 Form 层 codec，组件不再收 separator。
 */
export interface ICompUIRadioProps extends /* @vue-ignore */ RadioGroupProps {
  value?: any
  multiple?: boolean
  valueType?: TypedValueType
  options?: RadioProps[]
  button?: boolean
}
