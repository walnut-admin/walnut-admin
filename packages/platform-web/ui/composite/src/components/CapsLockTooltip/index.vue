<script lang="ts" setup>
import type { ICompExtraCapsLockTooltipProps } from './types'
import { useKeyModifier } from '@vueuse/core'
import { NTooltip } from 'naive-ui'
import { ref, watchEffect } from 'vue'

defineOptions({
  name: 'WCompExtraCapsLockToolTip',
})

withDefaults(defineProps<ICompExtraCapsLockTooltipProps>(), { lock: false })

const tooltipShow = ref(false)
const isFocus = ref(false)
const capsLockState = useKeyModifier('CapsLock')

function onShowTooltip() {
  if (!isFocus.value) return

  if (capsLockState.value) tooltipShow.value = true
  else tooltipShow.value = false
}

watchEffect(onShowTooltip)

function onTargetFocus() {
  isFocus.value = true
}

function onTargetBlur() {
  isFocus.value = false
  tooltipShow.value = false
}
</script>

<template>
  <NTooltip v-if="lock" v-model:show="tooltipShow" trigger="manual" placement="right">
    <template #default>
      {{ tooltipText }}
    </template>
    <template #trigger>
      <slot v-bind="{ onTargetFocus, onTargetBlur }" />
    </template>
  </NTooltip>

  <slot v-else v-bind="{ onTargetFocus, onTargetBlur }" />
</template>
