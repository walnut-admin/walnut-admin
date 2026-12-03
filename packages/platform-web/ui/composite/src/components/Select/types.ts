import type { SelectProps, TooltipProps } from 'naive-ui'

import type { TypedValueType } from '@walnut/hoc/valueCodec'

/**
 * 公开类型：naive Select 的全部 props + 值语义两件（valueType / multiple）。
 *
 * `value` 单独收成 `any`：`multiple` 下是数组、`valueType: 'boolean'` 下是布尔，
 * naive 的联合类型覆盖不了这些形态。分隔符序列化（`'1,2'` ⇄ 数组）归 Form 层
 * codec，组件不再收 separator。
 */
export interface ICompUISelectProps extends /* @vue-ignore */ SelectProps {
  value?: any
  multiple?: boolean
  valueType?: TypedValueType
  tooltip?: boolean
  tooltipThreshold?: number
  tooltipProps?: TooltipProps
}
