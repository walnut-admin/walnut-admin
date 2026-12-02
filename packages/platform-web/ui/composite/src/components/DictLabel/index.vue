<script lang="ts" setup>
import type { ICompUIDictLabelProps } from './types'
import { useUiT } from '@walnut/ui/i18n'
import { NTag } from 'naive-ui'
import { computed } from 'vue'

defineOptions({
  name: 'WCompUIDictLabel',
})

const { options, dictValue, tagType } = defineProps<ICompUIDictLabelProps>()

const t = useUiT()

const target = computed(() => options?.find((i) => i.value === dictValue))

/** 选项自带 tagType 优先，其次 props.tagType —— 都没有时按纯文本渲染（与 admin 原实现一致） */
const resolvedTagType = computed(() => target.value?.tagType ?? tagType)
</script>

<template>
  <template v-if="target">
    <NTag v-if="resolvedTagType" :type="resolvedTagType">
      {{ t(target.label, undefined, target.label) }}
    </NTag>
    <span v-else>{{ t(target.label, undefined, target.label) }}</span>
  </template>
</template>
