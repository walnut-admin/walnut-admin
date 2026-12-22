<script lang="ts" setup>
import { computed } from 'vue'
import { getAdrHref, normalizeAdrCode } from '../data/adr-refs'

/**
 * ADR 引用（跳转型）：真实 <a> 直达对应 ADR 页，title / status 只做原生提示，不拦跳转。
 * 自动增强由插件实时扫描 adr/NNNN-*.md 生成 href/title/status；手动 `<WAdrRef code="0055" />` 走静态 slug 兜底。
 */
const props = defineProps<{
  code: string | number
  label?: string
  href?: string
  title?: string
  status?: string
}>()

const normalized = computed(() => normalizeAdrCode(props.code))
const target = computed(() => props.href || getAdrHref(props.code))
const text = computed(() => props.label || `ADR ${normalized.value ?? String(props.code)}`)
const canonical = computed(() => `ADR ${normalized.value ?? String(props.code)}`)
const tooltip = computed(() => {
  const parts = [canonical.value]
  if (props.title) parts.push(props.title)
  if (props.status) parts.push(props.status)
  return parts.join(' · ')
})
const ariaLabel = computed(() => {
  if (!props.title) return canonical.value
  return `${canonical.value}：${props.title}${props.status ? `（${props.status}）` : ''}`
})
</script>

<template>
  <a
    v-if="target"
    class="w-adr-ref"
    :href="target"
    :title="tooltip"
    :aria-label="ariaLabel"
    :data-status="props.status || undefined"
  >
    <slot>{{ text }}</slot>
  </a>
  <span v-else class="w-adr-ref is-unresolved"><slot>{{ text }}</slot></span>
</template>
