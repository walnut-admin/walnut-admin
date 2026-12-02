<script lang="ts" setup>
import type { ICompUIButtonConfirmProps } from './types'
import WButton from '@walnut/ui/components/Button/index'
import { useUiT } from '@walnut/ui/i18n'
import { NPopconfirm } from 'naive-ui'

defineOptions({
  name: 'WCompUIButtonConfirm',
})

const { confirmMsg } = defineProps<ICompUIButtonConfirmProps>()

const emits = defineEmits<{ confirm: [e: MouseEvent] }>()

const t = useUiT()

function onPositiveClick(e: MouseEvent) {
  emits('confirm', e)
}
</script>

<template>
  <NPopconfirm @positive-click="onPositiveClick">
    <template #default>
      {{ t(confirmMsg ?? 'ui.confirm.message', undefined, confirmMsg ?? 'Are you sure?') }}
    </template>

    <template #trigger>
      <WButton v-bind="buttonProps" :debounce="0">
        <slot />
      </WButton>
    </template>
  </NPopconfirm>
</template>
