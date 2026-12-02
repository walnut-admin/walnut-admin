<script lang="ts" setup>
import type { ICompUIDictProps } from './types'
import { useUiT } from '@walnut/ui/i18n'
import { NSpin } from 'naive-ui'
import { computed } from 'vue'
import WCheckbox from '../Checkbox/index.vue'
import WRadio from '../Radio/index.vue'
import WSelect from '../Select/index.vue'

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
 */
const getTOptions = computed(() =>
  options.map((i) => {
    const resolved = labelResolver ? labelResolver(i.label, i) : i.label
    return { label: t(resolved, undefined, resolved), value: i.value }
  }),
)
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
