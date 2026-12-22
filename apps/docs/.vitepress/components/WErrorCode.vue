<script lang="ts" setup>
import type { ErrorEvidence } from '../data/error-codes'
import { computed } from 'vue'
import { getErrorCode } from '../data/error-codes'
import { getErrorFlow } from '../data/flows'
import WPopover from './WPopover.vue'
import WRichText from './WRichText.vue'

/**
 * 五位数业务错误码：触发元素显示码值，popover 给出「所属流程 / 名称 / 分组 / 用户侧表现 / 链接」。
 * 数据来自 sync-error-catalog.ts 现算的 error-codes.ts（90 码）；未知码降级为普通 <code>。
 */
const props = defineProps<{ code: string | number; label?: string }>()

const display = computed(() => String(props.code ?? '').trim())
const entry = computed(() => getErrorCode(props.code))
const triggerText = computed(() => props.label || entry.value?.code || display.value)
const flow = computed(() => (entry.value ? getErrorFlow(entry.value.flowId) : undefined))

const EVIDENCE_LABELS: Readonly<Record<ErrorEvidence, string>> = {
  production: '生产可触发',
  'drill-only': '仅演练（drill-only）',
  reserved: '预留（reserved）',
  deprecated: '已弃用',
}

const links = computed(() => {
  const current = entry.value
  if (!current) return []
  const raw = [
    { label: `流程：${current.flowName}`, href: current.flowHref },
    ...(flow.value?.links ?? []),
    { label: '错误码矩阵', href: '/content/errors/matrix' },
    { label: '错误码总览', href: '/content/errors/' },
  ]
  const seen = new Set<string>()
  const out: { label: string; href: string }[] = []
  for (const link of raw) {
    if (seen.has(link.href)) continue
    seen.add(link.href)
    out.push(link)
  }
  return out
})
</script>

<template>
  <WPopover
    v-if="entry"
    :label="`错误码 ${entry.code} ${entry.label} 详情`"
    :trigger-label="`错误码 ${entry.code}：${entry.label}，查看所属流程与详情`"
    trigger-class="w-error-trigger"
    panel-class="w-card-panel"
  >
    <template #trigger>{{ triggerText }}</template>
    <template #content>
      <div class="w-card w-error-card">
        <header class="w-card__head">
          <span class="w-card__kicker">错误码 · {{ entry.groupLabel }}</span>
          <span class="w-card__title">
            <span class="w-card__code">{{ entry.code }}</span>
            {{ entry.label }}
          </span>
        </header>
        <p class="w-card__message"><WRichText :text="entry.message" /></p>
        <dl class="w-card__meta">
          <div class="w-card__row">
            <dt>所属流程</dt>
            <dd>
              <a class="w-card__flow" :href="entry.flowHref">{{ entry.flowName }}</a>
            </dd>
          </div>
          <div class="w-card__row">
            <dt>常量 / 分组</dt>
            <dd><code class="w-rich__code">{{ entry.name }}</code> · {{ entry.groupLabel }}</dd>
          </div>
          <div class="w-card__row">
            <dt>用户侧表现</dt>
            <dd>{{ entry.userFacing }}</dd>
          </div>
          <div v-if="entry.note" class="w-card__row">
            <dt>边界</dt>
            <dd><WRichText :text="entry.note" /></dd>
          </div>
        </dl>
        <div class="w-card__badges">
          <span class="w-badge" :class="`is-${entry.evidence}`">{{
            EVIDENCE_LABELS[entry.evidence]
          }}</span>
          <span v-if="entry.locked" class="w-badge is-locked">语义锁定</span>
        </div>
        <nav class="w-card__links" aria-label="相关链接">
          <a v-for="link in links" :key="link.href" :href="link.href">{{ link.label }}</a>
        </nav>
      </div>
    </template>
  </WPopover>
  <code v-else class="w-pop-unknown">{{ display }}</code>
</template>
