<script lang="ts" setup>
import type { ICompExtraCopyProps } from './types'
import { useClipboard } from '@vueuse/core'
import { useUiT } from '@walnut/ui/i18n'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { NButton } from 'naive-ui'
import WIconButton from '../IconButton/index.vue'

defineOptions({
  name: 'WCompExtraCopy',
})

const { copiedDuring = 3000, icon = false, source } = defineProps<ICompExtraCopyProps>()

const emits = defineEmits<{ click: [e?: MouseEvent] }>()

const t = useUiT()

const { copy, copied } = useClipboard({
  copiedDuring,
  legacy: true,
})

// NButton（以及透传 buttonProps 的 WIconButton）直接调用 onClick prop ⇒ 用错误边界接住 rejection
const onClick = withErrorBoundary('onClick', async (e?: MouseEvent) => {
  if (!source) return
  await copy(source)
  emits('click', e)
})
</script>

<template>
  <NButton
    v-if="!icon"
    dashed
    size="tiny"
    :type="copied ? 'success' : 'info'"
    :disabled="!source"
    @click.stop="onClick"
  >
    {{
      copied ? t('app.base.success', undefined, 'Copied') : t('app.base.copy', undefined, 'Copy')
    }}
  </NButton>

  <WIconButton
    v-else
    :icon-props="{ icon: copied ? 'ant-design:check-circle-outlined' : 'ant-design:copy-outlined' }"
    :button-props="{ type: copied ? 'success' : 'info', text: true, onClick, disabled: !source }"
  />
</template>
