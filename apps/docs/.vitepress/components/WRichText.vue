<script lang="ts" setup>
import { computed } from 'vue'
import { splitRichText } from '../data/rich-text'

/** popover 文案里的反引号片段 → <code>；其余纯文本（不用 v-html）。 */
const props = defineProps<{ text: string }>()
const segments = computed(() => splitRichText(props.text))
</script>

<template>
  <span class="w-rich">
    <template v-for="(segment, index) in segments" :key="index">
      <code v-if="segment.code" class="w-rich__code">{{ segment.text }}</code>
      <template v-else>{{ segment.text }}</template>
    </template>
  </span>
</template>
