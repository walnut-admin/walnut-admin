<script lang="tsx" setup>
import type { TypedValueType } from '@walnut/hoc/valueCodec'
import type { Recordable } from 'easy-fns-ts'
import type { SelectOption, SelectProps, TooltipProps } from 'naive-ui'
import type { RenderOption } from 'naive-ui/es/_internal/select-menu/src/interface'
import { decodeTypedValue, encodeTypedValue } from '@walnut/hoc/valueCodec'
import { NSelect, NTooltip } from 'naive-ui'
import { useAttrs } from 'vue'

defineOptions({
  name: 'WCompUISelect',
})

// 字面量键声明：SFC 编译器解析不了跨文件的 mapped type（`Omit<…>` /
// `Partial<ExtractPropTypes<…>>`），那会让 valueType / valueSeparator / multiple 落到
// attrs 透传。`value` 与 defineModel 合并。
// 其余 naive props（options / clearable / defaultValue / onUpdateValue …）继续走 attrs fallthrough。
const props = withDefaults(
  defineProps<{
    value?: any
    multiple?: boolean
    valueType?: TypedValueType
    valueSeparator?: string
    tooltip?: boolean
    tooltipThreshold?: number
    tooltipProps?: TooltipProps
  }>(),
  {
    tooltipThreshold: 100,
    valueType: 'string',
  },
)

const value = defineModel<any>('value', {
  get: (v) => decodeTypedValue(v, props),
  set: (v) => encodeTypedValue(v, props),
})

const attrs = useAttrs() as SelectProps

const renderOption: RenderOption = ({ node, option, selected }) => {
  const label = (option as SelectOption).label
  return props.tooltip && label && label.length > props.tooltipThreshold ? (
    <NTooltip {...props.tooltipProps}>
      {{
        default: () =>
          attrs.renderLabel ? (
            attrs.renderLabel(option, selected)
          ) : (
            <span>{(option as Recordable).label}</span>
          ),
        trigger: () => node,
      }}
    </NTooltip>
  ) : (
    node
  )
}
</script>

<template>
  <!-- multiple 声明成 prop 后不再走 attrs fallthrough，必须显式绑定，否则多选静默失效 -->
  <NSelect v-model:value="value" :multiple="multiple" :render-option="renderOption">
    <template v-for="(slot, index) of Object.keys($slots)" :key="index" #[slot]>
      <slot :name="slot" />
    </template>
  </NSelect>
</template>
