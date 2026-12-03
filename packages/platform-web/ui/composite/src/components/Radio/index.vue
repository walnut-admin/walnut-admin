<script lang="ts" setup>
import type { TypedValueType } from '@walnut/hoc/valueCodec'
import type { RadioProps } from 'naive-ui'
import { decodeTypedValue, encodeTypedValue } from '@walnut/hoc/valueCodec'
import { NRadio, NRadioButton, NRadioGroup, NSpace } from 'naive-ui'

defineOptions({
  name: 'WCompUIRadio',
})

// 字面量键声明：SFC 编译器只解析字面量 / 具名类型，跨文件的 mapped type（`Omit<…>` /
// `Partial<ExtractPropTypes<…>>`）解析不出来，运行时会把 props 丢给 attrs 透传
// （valueType / valueSeparator 会变成 DOM attribute）。`value` 由 defineModel 声明，
// 这里的同名键与之合并（编译期 mergeModels）。
const props = withDefaults(
  defineProps<{
    value?: any
    multiple?: boolean
    valueType?: TypedValueType
    valueSeparator?: string
    options?: RadioProps[]
    button?: boolean
  }>(),
  {
    button: false,
    valueType: 'string',
  },
)

const value = defineModel<any>('value', {
  get: (v) => decodeTypedValue(v, props),
  set: (v) => encodeTypedValue(v, props),
})
</script>

<template>
  <NRadioGroup v-model:value="value">
    <template v-if="!button">
      <NSpace>
        <NRadio v-for="item in options" v-bind="item" :key="item.value as string">
          {{ item.label }}
        </NRadio>
      </NSpace>
    </template>
    <template v-else>
      <NRadioButton v-for="item in options" v-bind="item" :key="item.value as string">
        {{ item.label }}
      </NRadioButton>
    </template>
  </NRadioGroup>
</template>
