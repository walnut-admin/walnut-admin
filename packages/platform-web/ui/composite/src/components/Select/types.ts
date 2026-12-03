import type { SelectProps, TooltipProps } from 'naive-ui'

import type { TypedValueType } from '@walnut/hoc/valueCodec'

/**
 * 公开类型：naive Select 的全部 props + 值语义三件（valueType / valueSeparator / multiple）。
 *
 * `value` 单独收成 `any`：`valueSeparator` 下是字符串、`multiple` 下是数组、
 * `valueType: 'boolean'` 下是布尔，naive 的联合类型覆盖不了这些形态。
 */
export interface ICompUISelectProps extends /* @vue-ignore */ SelectProps {
  value?: any
  multiple?: boolean
  valueType?: TypedValueType
  valueSeparator?: string
  tooltip?: boolean
  tooltipThreshold?: number
  tooltipProps?: TooltipProps
}
