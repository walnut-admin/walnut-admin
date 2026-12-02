<script lang="ts" setup>
import type { ICompUIIconButtonProps } from './types'
import { createReusableTemplate } from '@vueuse/core'
import WButton from '@walnut/ui/components/Button/index'
import WIcon from '@walnut/ui/components/Icon/index'
import { useUiT } from '@walnut/ui/i18n'
import { NPopconfirm, NTooltip } from 'naive-ui'

defineOptions({
  name: 'WCompUIIconButton',
})

withDefaults(defineProps<ICompUIIconButtonProps>(), {
  tooltip: false,
  confirm: false,
})

const emits = defineEmits<{ confirm: [] }>()

const t = useUiT()

/* thanks to vueuse createReusableTemplate, make this more easy to read but a little dumb? */
/* IS THIS STUPID? OVER KILLED */
const [DefineIconButton, ReuseIconButton] = createReusableTemplate()
const [DefineConfirm, ReuseConfirm] = createReusableTemplate()
const [DefineTooltip, ReuseTooltip] = createReusableTemplate()

function onPositiveClick() {
  emits('confirm')
}
</script>

<template>
  <DefineIconButton>
    <WButton v-bind="buttonProps" text :debounce="0">
      <template #icon>
        <WIcon v-bind="iconProps!" />
      </template>
    </WButton>
  </DefineIconButton>

  <DefineConfirm>
    <NPopconfirm v-bind="popConfirmProps" @positive-click="onPositiveClick">
      <template #default>
        <div class="whitespace-nowrap">
          {{ t(confirmMsg ?? 'ui.confirm.message', undefined, confirmMsg ?? 'Are you sure?') }}
        </div>
      </template>

      <template #trigger>
        <ReuseIconButton @click.prevent.capture />
      </template>
    </NPopconfirm>
  </DefineConfirm>

  <DefineTooltip>
    <NTooltip v-bind="tooltipProps" trigger="hover">
      <template #default>
        <div class="whitespace-nowrap">
          {{ tooltipMsg }}
        </div>
      </template>

      <template #trigger>
        <span class="inline-flex items-center">
          <ReuseConfirm v-if="confirm" />
          <ReuseIconButton v-else />
        </span>
      </template>
    </NTooltip>
  </DefineTooltip>

  <ReuseIconButton v-if="!tooltip && !confirm" />
  <ReuseTooltip v-else-if="tooltip" />
  <ReuseConfirm v-else-if="confirm" />
</template>
