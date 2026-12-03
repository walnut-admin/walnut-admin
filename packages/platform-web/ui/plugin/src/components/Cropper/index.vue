<script lang="ts" setup>
import type { WCompExtraAbsImageInst } from '@walnut/ui/components/AbsImage/index'
import type { ICompVendorCropperProps } from './types'
import { useDebounceFn } from '@vueuse/core'
import { base64ToBlob } from '@walnut/client/browser/file/base64'
import { downloadByUrl } from '@walnut/client/browser/file/download'
import { useBlob } from '@walnut/client/hooks/web/useBlob'
import WIconButton from '@walnut/ui-composite/components/IconButton/index'
import WAbsImage from '@walnut/ui/components/AbsImage/index'
import { useUiT } from '@walnut/ui/i18n'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import {
  CropperCanvas,
  CropperCrosshair,
  CropperGrid,
  CropperHandle,
  CropperImage,
  CropperSelection,
  CropperShade,
  CropperViewer,
} from 'cropperjs'
import { NSpace } from 'naive-ui'
import { customAlphabet } from 'nanoid'
import { nextTick, ref, shallowRef, useTemplateRef, watchEffect } from 'vue'

defineOptions({
  name: 'WCompVendorCropper',
})

const { disabled = false } = defineProps<ICompVendorCropperProps>()

const nanoid = customAlphabet('1234567890abcdef', 10)

const blobURL = defineModel<string>('value')
const srcURL = defineModel<string>('src')

// need to call $define to work
CropperCanvas.$define()
CropperImage.$define()
CropperSelection.$define()
CropperShade.$define()
CropperHandle.$define()
CropperViewer.$define()
CropperGrid.$define()
CropperCrosshair.$define()

// 用户可见文案走 base 的 i18n 座位（`@walnut/ui/i18n`）：包内不再 import admin 的 locales
const t = useUiT()

const selectionId = ref(`cropper-${nanoid(8)}`)
watchEffect(() => {
  console.log(`Cropper ID: ${selectionId.value}`)
})

const blobRef = shallowRef<Blob>()
const absImageRef = useTemplateRef<WCompExtraAbsImageInst>('absImageRef')
const cropperImageRef = useTemplateRef<CropperImage>('cropperImageRef')
const cropperSelectionRef = useTemplateRef<CropperSelection>('cropperSelectionRef')

const initSelectionData = ref<{
  x: number
  y: number
  width: number
  height: number
}>()

const { createBlobUrl: createBlobUrlCropper, tempBlobURL: tempBlobURLCropper } = useBlob()

const onSelectionChange = useDebounceFn(async (e: any) => {
  await onGetCropperValue()
  initSelectionData.value = e.detail
}, 500)

async function onReset() {
  cropperImageRef.value!.$resetTransform()
  cropperImageRef.value!.$center('cover')

  cropperSelectionRef.value!.$change(
    initSelectionData.value?.x as number,
    initSelectionData.value?.y as number,
    initSelectionData.value?.width,
    initSelectionData.value?.height,
  )
  cropperSelectionRef.value!.$center()

  await onGetCropperValue()
}

async function onScale(scale: number) {
  if (scale === 1) cropperImageRef.value!.$scale(-1, 1)

  if (scale === 2) cropperImageRef.value!.$scale(1, -1)

  await onGetCropperValue()
}

async function onRotate(n: string) {
  cropperImageRef.value!.$rotate(n)

  await onGetCropperValue()
}

async function onZoom(n: number) {
  cropperImageRef.value!.$zoom(n)

  await onGetCropperValue()
}

async function onDownload() {
  await onGetCropperValue()

  await downloadByUrl(tempBlobURLCropper.value!)
}

async function onUploadChange() {
  await nextTick()
  srcURL.value = await absImageRef.value?.onGetBlobURL()
  await onGetCropperValue()
}

async function onGetCropperValue() {
  try {
    const canvas = await cropperSelectionRef.value?.$toCanvas()
    const base64 = canvas?.toDataURL('image/png')
    const blob = await base64ToBlob(base64!)
    blobRef.value = blob
    await createBlobUrlCropper(blob)
    blobURL.value = tempBlobURLCropper.value
  } catch (error) {
    console.log(error)
  }
}

const buttons = [
  {
    icon: 'ant-design:zoom-in-outlined',
    event: () => onZoom(0.1),
    helpMessage: t('comp.cropper.zoomin'),
  },
  {
    icon: 'ant-design:zoom-out-outlined',
    event: () => onZoom(-0.1),
    helpMessage: t('comp.cropper.zoomout'),
  },
  {
    icon: 'mdi:flip-horizontal',
    event: () => onScale(1),
    helpMessage: t('comp.cropper.fliph'),
  },
  {
    icon: 'mdi:flip-vertical',
    event: () => onScale(2),
    helpMessage: t('comp.cropper.flipv'),
  },
  {
    icon: 'ant-design:rotate-right-outlined',
    event: () => onRotate('-45deg'),
    helpMessage: t('comp.cropper.clockwise-rotate'),
  },
  {
    icon: 'ant-design:rotate-left-outlined',
    event: () => onRotate('45deg'),
    helpMessage: t('comp.cropper.anti-clockwise-rotate'),
  },
  {
    icon: 'ant-design:reload-outlined',
    event: () => onReset(),
    helpMessage: t('app.base.reset'),
  },
  {
    icon: 'ant-design:download-outlined',
    event: () => onDownload(),
    helpMessage: t('app.base.download'),
  },
]

defineExpose({
  onGetCropperBlob: () => blobRef.value ?? absImageRef.value?.onGetBlob(),
  // `WCropperInst.onRefresh` 的契约是同步 `() => void`，调用方（AvatarUpload 的全屏切换）
  // 不会 await；`onReset` 是 async（内部有 `cropperImageRef.value!` 这类可能抛错的同步访问），
  // 抛错会变成没人接的 rejection ⇒ 交给错误边界
  onRefresh: withErrorBoundary('onRefresh', onReset),
})
</script>

<template>
  <!-- eslint-disable vue/component-name-in-template-casing -->
  <div class="h-full w-full flex items-start justify-center gap-4 p-4">
    <!-- main -->
    <div
      class="h-[60vh] max-h-[700px] max-w-[900px] w-[60vw] flex flex-shrink-0 items-center justify-center bg-black"
    >
      <cropper-canvas background :disabled="disabled" class="h-full w-full">
        <cropper-image
          v-if="src"
          ref="cropperImageRef"
          :src="src"
          :alt="alt"
          :rotatable="src"
          :scalable="src"
          :skewable="src"
          :translatable="src"
          cross-origin="anonymous"
        />
        <cropper-shade hidden />
        <cropper-handle action="select" plain />
        <cropper-handle action="move" plain />
        <cropper-selection
          :id="selectionId"
          ref="cropperSelectionRef"
          initial-coverage="0.5"
          :movable="src"
          :resizable="src"
          :zoomable="src"
          :keyboard="src"
          :outlined="src"
          @change="onSelectionChange"
        >
          <cropper-grid role="grid" bordered covered />
          <cropper-crosshair centered />
          <cropper-handle action="move" theme-color="rgba(255, 255, 255, 0.35)" />
          <cropper-handle action="n-resize" />
          <cropper-handle action="e-resize" />
          <cropper-handle action="s-resize" />
          <cropper-handle action="w-resize" />
          <cropper-handle action="ne-resize" />
          <cropper-handle action="nw-resize" />
          <cropper-handle action="se-resize" />
          <cropper-handle action="sw-resize" />
        </cropper-selection>
      </cropper-canvas>
    </div>

    <!-- right -->
    <div class="max-w-[400px] w-[25vw] flex flex-shrink-0 flex-col gap-4">
      <!-- main thumbnail -->
      <cropper-viewer
        class="h-[25vh] max-h-[200px] w-full border border-bodyColor"
        :selection="`#${selectionId}`"
      />

      <!-- grid thumbnail -->
      <div class="grid grid-cols-24 gap-x-2.5">
        <div class="col-span-12">
          <cropper-viewer
            class="h-[80px] w-full border border-bodyColor"
            :selection="`#${selectionId}`"
          />
        </div>
        <div class="col-span-8">
          <cropper-viewer
            class="h-[60px] w-full border border-bodyColor"
            :selection="`#${selectionId}`"
          />
        </div>
        <div class="col-span-4">
          <cropper-viewer
            class="h-[40px] w-full border border-light-50"
            :selection="`#${selectionId}`"
          />
        </div>
      </div>

      <!-- button area -->
      <NSpace>
        <WAbsImage ref="absImageRef" @change="onUploadChange">
          <WIconButton
            :icon-props="{ icon: 'ant-design:picture-outlined' }"
            :button-props="{ text: false }"
            tooltip
            :tooltip-msg="t('comp.cropper.choose')"
          />
        </WAbsImage>

        <WIconButton
          v-for="item in buttons"
          :key="item.icon"
          :icon-props="{ icon: item.icon }"
          :button-props="{ text: false, disabled: !src, onClick: item.event }"
          tooltip
          :tooltip-msg="item.helpMessage"
        />
      </NSpace>
    </div>
  </div>
</template>
