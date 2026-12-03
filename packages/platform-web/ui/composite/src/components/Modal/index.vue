<script lang="ts" setup>
import type { ICompUIModalProps } from './types'
import WTitle from '@walnut/ui/components/Title/index'
import { useUiT } from '@walnut/ui/i18n'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { toggleClass } from 'easy-fns-ts'
import { NButton, NModal, NSpace, NSpin } from 'naive-ui'
import { nextTick, ref, useAttrs, useTemplateRef } from 'vue'
import WAppFullScreen from '../AppFullScreen/index.vue'
import WScrollbar from '../Scrollbar/index.vue'

defineOptions({
  name: 'WCompUIModal',
})

const props = withDefaults(defineProps<ICompUIModalProps>(), {
  width: '25%',
  height: 'auto',
  draggable: true,
  fullscreen: true,
  defaultButton: true,
  segmented: true,
})
const emits = defineEmits<{ yes: []; no: []; fullscreen: [boolean] }>()

const attrs = useAttrs()

const t = useUiT()

const show = defineModel<boolean>('show', { required: true, default: false })

const modalRef = useTemplateRef<any>('modalRef')
const isFullscreen = ref(false)
const slotRenderFlag = ref(true)

function onFullScreen() {
  const dragDom = modalRef.value?.containerRef.querySelector('.w-modal')

  isFullscreen.value = !isFullscreen.value

  toggleClass(dragDom, 'modal-fullscreen', isFullscreen.value)

  emits('fullscreen', isFullscreen.value)

  slotRenderFlag.value = false
  nextTick(() => {
    slotRenderFlag.value = true
  })
}

function onNo() {
  emits('no')
}

function onYes() {
  emits('yes')
}

// n-modal 直接调用 onUpdateShow prop（`call(onUpdateShow, show)`）⇒ 用错误边界接住 rejection
const onUpdateShow = withErrorBoundary('onUpdateShow', async (v: boolean) => {
  if (props.beforeClose) {
    const res = await props.beforeClose()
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
  <NModal
    ref="modalRef"
    preset="card"
    :show="show"
    :show-icon="false"
    :auto-focus="false"
    :style="{ width }"
    :segmented="
      segmented
        ? {
            content: 'soft',
            footer: 'soft',
          }
        : {}
    "
    @update:show="onUpdateShow"
  >
    <template #header>
      <WTitle prefix="bar" :help-message="helpMessage">
        {{ title }}
      </WTitle>
    </template>

    <template v-if="fullscreen" #header-extra>
      <WAppFullScreen
        class="mr-2 cursor-pointer leading-1"
        :is-fullscreen="isFullscreen"
        :click-event="onFullScreen"
      />
    </template>

    <template #default>
      <WScrollbar :height="isFullscreen ? 'calc(100vh - 180px)' : height">
        <NSpin :show="loading">
          <slot v-if="slotRenderFlag" />
        </NSpin>
      </WScrollbar>
    </template>

    <template #action>
      <NSpace v-if="defaultButton" size="small" class="float-right">
        <NButton
          v-if="attrs.closable"
          size="small"
          :disabled="loading"
          @click="onUpdateShow(false)"
        >
          {{ t('app.base.no', undefined, 'No') }}
        </NButton>

        <NButton size="small" type="primary" :disabled="loading" :loading="loading" @click="onYes">
          {{ t('app.base.yes', undefined, 'Yes') }}
        </NButton>
      </NSpace>

      <slot name="action" />
    </template>
  </NModal>
</template>

<style>
.modal-fullscreen {
  width: 100vw !important;
  height: 100vh !important;
  top: 0 !important;
  left: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
}
</style>
