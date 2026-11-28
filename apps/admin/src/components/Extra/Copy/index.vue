<script lang="ts" setup>
import type { ICompExtraCopyProps } from './types'
import { useClipboard } from '@vueuse/core'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

defineOptions({
  name: 'WCompExtraCopy',
})

const { copiedDuring = 3000, icon = false, source } = defineProps<ICompExtraCopyProps>()

const emits = defineEmits<{ click: [e?: MouseEvent] }>()

const { copy, copied } = useClipboard({
  copiedDuring,
  legacy: true,
})

// n-button（以及透传 buttonProps 的 WIconButton）直接调用 onClick prop ⇒ 用错误边界接住 rejection
const onClick = withErrorBoundary('onClick', async (e?: MouseEvent) => {
  if (!source) return
  await copy(source)
  emits('click', e)
})
</script>

<template>
  <n-button
    v-if="!icon"
    dashed
    size="tiny"
    :type="copied ? 'success' : 'info'"
    :disabled="!source"
    @click.stop="onClick"
  >
    {{ copied ? $t('app.base.success') : $t('app.base.copy') }}
  </n-button>

  <WIconButton
    v-else
    :icon-props="{ icon: copied ? 'ant-design:check-circle-outlined' : 'ant-design:copy-outlined' }"
    :button-props="{ type: copied ? 'success' : 'info', text: true, onClick, disabled: !source }"
  />
</template>
