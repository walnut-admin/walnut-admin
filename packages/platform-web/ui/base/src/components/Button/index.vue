<script lang="tsx" setup>
import type { ICompUIButtonProps } from './types'
import { useDebounceFn } from '@vueuse/core'
import { NButton } from 'naive-ui'
import { useUiPermission } from '../../permission'
import WIcon from '../Icon/index.vue'

defineOptions({
  name: 'WCompUIButton',
})

const { debounce = 100, textProp, testId, auth } = defineProps<ICompUIButtonProps>()

const emits = defineEmits<{ click: [e: MouseEvent] }>()

/**
 * 权限判断走 inject 座位（`src/permission.ts`）：未 provide 时全允许。
 * base 不 import 宿主的 user-permission store（UI 层级架构计划 §3.2 的解耦方式）。
 */
const hasPermission = useUiPermission()

function onClick(e: MouseEvent) {
  emits('click', e)
}

const debounceClick = useDebounceFn(onClick, debounce)

const onFinalClick = (e: MouseEvent) => (debounce ? debounceClick(e) : onClick(e))

const ButtonText = () => textProp && (typeof textProp === 'string' ? textProp : textProp())
</script>

<template>
  <NButton v-if="!auth || hasPermission(auth)" :data-testid="testId" @click="onFinalClick">
    <template #default>
      <ButtonText v-if="textProp" />
      <slot v-else name="default" />
    </template>

    <template #icon>
      <WIcon v-if="icon" :icon="icon" />
      <slot v-else name="icon" />
    </template>
  </NButton>
</template>
