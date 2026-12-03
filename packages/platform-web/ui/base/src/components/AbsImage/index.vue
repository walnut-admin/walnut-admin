<script lang="ts" setup>
import type { UploadFileInfo } from 'naive-ui'
import { useObjectUrl } from '@vueuse/core'
import { blobToBase64 } from '@walnut/client/browser/file/base64'
import { NUpload } from 'naive-ui'
import { shallowRef } from 'vue'

defineOptions({
  name: 'WCompExtraAbsImage',
})

const emits = defineEmits<{ change: [] }>()

const currentFile = shallowRef<Blob>()
const objectUrl = useObjectUrl(currentFile)

function onUploadChange(options: { file: UploadFileInfo }) {
  currentFile.value = options.file.file!

  emits('change')
}

defineExpose({
  onGetBlobURL: () => objectUrl.value,
  onGetBase64: () => blobToBase64(currentFile.value!),
  onGetBlob: () => currentFile.value,
})
</script>

<template>
  <NUpload
    :default-upload="false"
    :show-file-list="false"
    accept=".jpg, .jpeg, .png"
    @change="onUploadChange"
  >
    <slot />
  </NUpload>
</template>
