<script lang="ts" setup>
import { computed } from 'vue'
import { getTerm } from '../data/terms'
import WPopover from './WPopover.vue'
import WRichText from './WRichText.vue'

/**
 * 专业术语：触发元素显示命中的原文，popover 给出简短释义与可选链接。
 * `term`（或 `id`）为字典 id；`code="1"` 表示来自 inline code（保留等宽代码观感）。
 * 未知术语降级为普通文本 / <code>。
 */
const props = defineProps<{
  term?: string
  id?: string
  label?: string
  code?: boolean | string | number
}>()

const key = computed(() => props.term ?? props.id ?? '')
const entry = computed(() => getTerm(key.value))
const display = computed(() => props.label || entry.value?.label || key.value)
const isCode = computed(
  () => props.code === true || props.code === '1' || props.code === 1 || props.code === '',
)
</script>

<template>
  <WPopover
    v-if="entry"
    :label="`术语 ${entry.label} 释义`"
    :trigger-label="`${display}：查看术语释义`"
    :trigger-class="isCode ? 'w-term-trigger w-term-trigger--code' : 'w-term-trigger'"
    panel-class="w-card-panel"
  >
    <template #trigger>{{ display }}</template>
    <template #content>
      <div class="w-card w-term-card">
        <header class="w-card__head">
          <span class="w-card__kicker">术语</span>
          <span class="w-card__title">
            {{ entry.label }}
            <span v-if="display !== entry.label" class="w-card__alias">{{ display }}</span>
          </span>
        </header>
        <p class="w-card__message"><WRichText :text="entry.summary" /></p>
        <nav v-if="entry.links.length" class="w-card__links" aria-label="相关链接">
          <a v-for="link in entry.links" :key="link.href" :href="link.href">{{ link.label }}</a>
        </nav>
      </div>
    </template>
  </WPopover>
  <code v-else-if="isCode" class="w-pop-unknown">{{ display }}</code>
  <span v-else>{{ display }}</span>
</template>
