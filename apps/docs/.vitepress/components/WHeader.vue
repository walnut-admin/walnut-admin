<script lang="ts" setup>
import { computed } from 'vue'
import { getHeader, HEADER_DIRECTION_LABELS } from '../data/headers'
import WPopover from './WPopover.vue'
import WRichText from './WRichText.vue'

/**
 * 请求头 / 响应头字段：触发元素显示字段名，popover 给出方向、说明与相关链接。
 * 匹配大小写不敏感（文档里 x-client-type / X-Client-Type 混用）；未知名称降级为普通 <code>。
 */
const props = defineProps<{ name: string; label?: string }>()

const display = computed(() => props.label || props.name)
const entry = computed(() => getHeader(props.name))
const directionLabel = computed(() =>
  entry.value ? HEADER_DIRECTION_LABELS[entry.value.direction] : '请求头',
)
</script>

<template>
  <WPopover
    v-if="entry"
    :label="`${entry.name} ${directionLabel}说明`"
    :trigger-label="`${display}：${directionLabel}，查看说明`"
    trigger-class="w-header-trigger"
    panel-class="w-card-panel"
  >
    <template #trigger>{{ display }}</template>
    <template #content>
      <div class="w-card w-header-card">
        <header class="w-card__head">
          <span class="w-card__kicker">HTTP 头 · {{ directionLabel }}</span>
          <span class="w-card__title"
            ><code class="w-card__code w-card__code--name">{{ entry.name }}</code></span
          >
        </header>
        <p class="w-card__message"><WRichText :text="entry.summary" /></p>
        <p v-if="entry.detail" class="w-card__note"><WRichText :text="entry.detail" /></p>
        <div class="w-card__badges">
          <span class="w-badge" :class="`is-${entry.direction}`">{{ directionLabel }}</span>
        </div>
        <nav v-if="entry.links.length" class="w-card__links" aria-label="相关链接">
          <a v-for="link in entry.links" :key="link.href" :href="link.href">{{ link.label }}</a>
        </nav>
      </div>
    </template>
  </WPopover>
  <code v-else class="w-pop-unknown">{{ display }}</code>
</template>
