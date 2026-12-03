<script lang="ts" setup>
import type { ICompUIDrawerProps } from './types'
import WTitle from '@walnut/ui/components/Title/index'
import { useUiT } from '@walnut/ui/i18n'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { NButton, NDrawer, NDrawerContent, NSpace, NSpin } from 'naive-ui'

defineOptions({
  name: 'WCompUIDrawer',
})

const {
  closable = false,
  loading = false,
  defaultButton = true,
  beforeClose,
} = defineProps<ICompUIDrawerProps>()

const emits = defineEmits<{ yes: []; no: [] }>()

const t = useUiT()

const show = defineModel<boolean>('show', { required: true, default: false })

function onNo() {
  emits('no')
}

function onYes() {
  emits('yes')
}

// n-drawer 直接调用 onUpdateShow prop（`call(onUpdateShow, show)`）⇒ 用错误边界接住 rejection
const onUpdateShow = withErrorBoundary('onUpdateShow', async (v: boolean) => {
  if (beforeClose) {
    const res = await beforeClose()
    if (!res) return

    show.value = v
    if (!v) onNo()
  } else {
    show.value = v
    if (!v) onNo()
  }
})
</script>

<template>
  <NDrawer :show="show" native-scrollbar :auto-focus="false" @update:show="onUpdateShow">
    <NDrawerContent :native-scrollbar="false" :closable="closable">
      <template #header>
        <WTitle prefix="bar" :help-message="helpMessage">
          {{ title }}
        </WTitle>
      </template>

      <template #default>
        <NSpin :show="loading">
          <slot />
        </NSpin>
      </template>

      <template #footer>
        <slot v-if="$slots.footer" name="footer" />
        <NSpace v-else-if="defaultButton" size="small">
          <NButton size="small" :disabled="loading" @click="onUpdateShow(false)">
            {{ t('app.base.no', undefined, 'No') }}
          </NButton>

          <NButton
            size="small"
            type="primary"
            :disabled="loading"
            :loading="loading"
            @click="onYes"
          >
            {{ t('app.base.yes', undefined, 'Yes') }}
          </NButton>
        </NSpace>
      </template>
    </NDrawerContent>
  </NDrawer>
</template>
