import type { CheckboxProps } from 'naive-ui'

import type { TypedValueType } from '@walnut/hoc/valueCodec'

/**
 * 公开类型：naive Checkbox 的 props + 值语义两件（valueType / multiple）。
 *
 * `value` 单独收成 `any`：`multiple` 时是数组，`valueType: 'boolean'` 时是布尔（数组），
 * naive 的 `string | number` 覆盖不了这些形态。分隔符序列化（`'1,2'` ⇄ 数组）归
 * Form 层 codec，组件不再收 separator。
 */
export interface ICompUICheckboxProps extends /* @vue-ignore */ CheckboxProps {
  value?: any
  multiple?: boolean
  valueType?: TypedValueType
  options: CheckboxProps[]
}
