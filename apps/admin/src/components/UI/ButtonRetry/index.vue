<script lang="ts" setup>
import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonRetryProps } from './types'
import WButtonRetryPresentational from '@walnut/ui-composite/components/ButtonRetry/index'
import { useCountdownStorage } from '@/hooks/component/useCountdown'

defineOptions({
  name: 'WCompUIButtonRetry',
})

const { retrySeconds = 60, retryKey } = defineProps<ICompUIButtonRetryProps>()
const emits = defineEmits<{ click: [e: MouseEvent]; retryClick: [startCountDown: Fn] }>()

/**
 * 倒计时（持久化 Map + i18n 文案）留在 admin 的包装层：
 * `presentational.vue` 只收 `countdownText`，P2 可直接平移进 composite 包。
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
