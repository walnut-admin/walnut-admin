<script lang="ts" setup>
import type { ICompUIDictProps } from './types'
import { coerceScalar } from '@walnut/hoc/valueCodec'
import { useUiT } from '@walnut/ui/i18n'
import { NSpin } from 'naive-ui'
import { computed } from 'vue'
import WCheckbox from '../Checkbox/index'
import WRadio from '../Radio/index'
import WSelect from '../Select/index'

defineOptions({
  name: 'WCompUIDict',
})

const {
  renderType = 'select',
  options = [],
  componentProps,
  loading = false,
  labelResolver,
} = defineProps<ICompUIDictProps>()

const dictValue = defineModel<any>('value', { required: true })

const t = useUiT()

/**
 * 字典数据源由调用方注入（`options`）；包层只负责渲染契约。
 * `labelResolver` 默认 identity，结果再走 `useUiT()` 翻译 ——
 * label 是 i18n key 时与 admin 原 `t(i.label)` 行为一致，是纯文本时回退到原文。
 *
 * `value` 按 `componentProps.valueType` 与渲染件做**同一套**标量转换：
 * 字典的 wire 值是字符串（如 `sys_shared_status` 的 `'true'` / `'false'`），
 * 而 boolean 模式下表单模型与控件值都是 JS 布尔 —— 只转 model 不转 options 会让
 * 「布尔模型与字符串选项严格比较」永远不命中，回显因此丢失（B1 修的就是这一处）。
 * 空字符串不转换：`Number('')` 是 0，会把「未配置」变成合法选项。
 */
const getTOptions = computed(() => {
  const valueType = componentProps?.valueType ?? 'string'

  return options.map((i) => {
    const resolved = labelResolver ? labelResolver(i.label, i) : i.label
    return {
      label: t(resolved, undefined, resolved),
      value: i.value === '' ? i.value : coerceScalar(i.value, valueType),
    }
  })
})
</script>

<template>
  <NSpin :show="loading" :content-style="{ width: '100% !important' }">
    <!-- @vue-ignore -->
    <WSelect
      v-if="renderType === 'select' && getTOptions?.length"
      v-model:value="dictValue"
      :options="getTOptions"
      v-bind="componentProps"
    />

    <!-- @vue-ignore -->
    <WCheckbox
      v-if="renderType === 'checkbox' && getTOptions?.length"
      v-model:value="dictValue"
      :options="getTOptions"
      v-bind="componentProps"
      multiple
    />

    <!-- @vue-ignore -->
    <WRadio
      v-if="renderType === 'radio' && getTOptions?.length"
      v-model:value="dictValue"
      :options="getTOptions"
      v-bind="componentProps"
    />
  </NSpin>
</template>

<style scoped>
.w-spin-container {
  width: 100% !important;
}
</style>
