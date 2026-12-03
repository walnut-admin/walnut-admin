<script lang="ts" setup>
import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonRetryProps } from './types'
import { useCountdownStorage } from '../../hooks/useCountdown'
import WButtonRetryPresentational from './presentational.vue'

defineOptions({
  name: 'WCompUIButtonRetry',
})

const { retrySeconds = 60, retryKey } = defineProps<ICompUIButtonRetryProps>()
const emits = defineEmits<{ click: [e: MouseEvent]; retryClick: [startCountDown: Fn] }>()

/**
 * 倒计时包装（持久化 Map + i18n 文案）：实现随 `useCountdownStorage` 一起住在 composite，
 * 展示契约交给 `presentational.vue`（只收 `countdownText`）。2026-12 B1 从 admin 的
 * `UI/ButtonRetry` 整目录迁入 —— 包内不再有宿主包装层。
 */
const { retryText, resume } = useCountdownStorage({
  persistKey: retryKey,
  persistSeconds: retrySeconds,
})

function onClick(e: MouseEvent) {
  emits('click', e)
}

function onRetryClick() {
  emits('retryClick', () => resume())
}

defineExpose({
  onStartCountdown: () => resume(),
})
</script>

<template>
  <WButtonRetryPresentational
    :countdown-text="retryText"
    @click="onClick"
    @retry-click="onRetryClick"
  >
    <slot />
  </WButtonRetryPresentational>
</template>
