<script lang="ts" setup>
import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonProps } from '../Button'
import type { ICompUIButtonRetryProps } from './types'
import { useAttrs } from 'vue'
import { useCountdownStorage } from '@/hooks/component/useCountdown'

defineOptions({
  name: 'WCompUIButtonRetry',
})

const { retrySeconds = 60, retryKey } = defineProps<ICompUIButtonRetryProps>()
const emits = defineEmits<{ click: [e: MouseEvent]; retryClick: [startCountDown: Fn] }>()

const attrs = useAttrs() as ICompUIButtonProps

const { retryText, resume } = useCountdownStorage({
  persistKey: retryKey,
  persistSeconds: retrySeconds,
})

function onButtonClick(e: MouseEvent) {
  emits('click', e)
  emits('retryClick', () => resume())
}

defineExpose({
  onStartCountdown: () => resume(),
})
</script>

<template>
  <WButton
    :disabled="!!retryText"
    :debounce="0"
    :text-prop="retryText ?? attrs.textProp"
    @click="onButtonClick"
  >
    <slot />
  </WButton>
</template>
