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
 * 倒计时（持久化 Map + i18n 文案）留在 admin 的持久化包装层：
 * 纯展示件在 `@walnut/ui-composite` 的 ButtonRetry（只收 `countdownText`），
 * 本文件负责 persistKey / 倒计时恢复，并把文案与事件转交给它。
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
