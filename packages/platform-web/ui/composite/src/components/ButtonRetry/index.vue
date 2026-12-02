<script lang="ts" setup>
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import type { ICompUIButtonRetryPresentationalProps } from './types'
import WButton from '@walnut/ui/components/Button/index'
import { useAttrs } from 'vue'

defineOptions({
  name: 'WCompUIButtonRetryPresentational',
})

const { countdownText } = defineProps<ICompUIButtonRetryPresentationalProps>()

const emits = defineEmits<{ click: [e: MouseEvent]; retryClick: [] }>()

const attrs = useAttrs() as ICompUIButtonProps

function onButtonClick(e: MouseEvent) {
  emits('click', e)
  emits('retryClick')
}
</script>

<template>
  <WButton
    :disabled="!!countdownText"
    :debounce="0"
    :text-prop="countdownText ?? attrs.textProp"
    @click="onButtonClick"
  >
    <slot />
  </WButton>
</template>
