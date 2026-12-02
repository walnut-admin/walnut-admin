<script lang="ts" setup>
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import WButton from '@walnut/ui/components/Button/index'
import { useAttrs } from 'vue'

defineOptions({
  name: 'WCompUIButtonRetryPresentational',
})

/**
 * 纯展示版：倒计时状态由外部传入（`countdownText`），自己不读持久化 / i18n。
 *
 * P2 建 composite 包时把这个文件整体迁出；admin 侧保留 `index.vue` 的倒计时包装
 * （`useCountdownStorage` 是宿主能力）。P1 只做解耦，不迁包。
 */
const { countdownText } = defineProps<{ countdownText?: string }>()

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
