<script lang="ts" setup>
import type { TypedValueType } from '@walnut/hoc/valueCodec'
import type { CheckboxProps } from 'naive-ui'
import { decodeTypedValue, encodeTypedValue } from '@walnut/hoc/valueCodec'
import { NCheckbox, NCheckboxGroup, NSpace } from 'naive-ui'

defineOptions({
  name: 'WCompUICheckbox',
})

// 字面量键声明：SFC 编译器解析不了跨文件的 mapped type（`Omit<…>` /
// `Partial<ExtractPropTypes<…>>`），那会让 valueType / valueSeparator / multiple 落到
// attrs 透传。`value` 与 defineModel 合并。
const props = withDefaults(
  defineProps<{
    value?: any
    multiple?: boolean
    valueType?: TypedValueType
    valueSeparator?: string
    options: CheckboxProps[]
  }>(),
  {
    valueType: 'string',
  },
)

const value = defineModel<any>('value', {
  get: (v) => decodeTypedValue(v, props),
  set: (v) => encodeTypedValue(v, props),
})
</script>

<template>
  <NCheckboxGroup v-model:value="value">
    <NSpace>
      <NCheckbox v-for="item in options" :key="item.value" v-bind="item">
        {{ item.label }}
      </NCheckbox>
    </NSpace>
  </NCheckboxGroup>
</template>
