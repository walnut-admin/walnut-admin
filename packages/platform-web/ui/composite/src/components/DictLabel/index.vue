<script lang="ts" setup>
import type { ICompUIDictLabelProps } from './types'
import { coerceScalar } from '@walnut/hoc/valueCodec'
import { useUiT } from '@walnut/ui/i18n'
import { NTag } from 'naive-ui'
import { computed } from 'vue'

defineOptions({
  name: 'WCompUIDictLabel',
})

const { options, dictValue, tagType } = defineProps<ICompUIDictLabelProps>()

const t = useUiT()

/**
 * 字典值与行值的匹配走 `coerceScalar(..., 'boolean')`：
 * `sys_shared_status` 的字典值是字符串 `'true'` / `'false'`，而布尔列（表格 status、
 * 描述列表的 boolean 值）是 JS 布尔 —— 严格 `===` 在跨协议时永远不命中，标签因此丢失。
 * 该转换对非布尔值原样返回（数字 / 普通字符串不受影响），所以对所有字典都安全。
 */
const target = computed(() =>
  options?.find((i) => coerceScalar(i.value, 'boolean') === coerceScalar(dictValue, 'boolean')),
)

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
