<script lang="ts" setup>
import type { ICompUIColorPickerProps } from './types'
import { useEyeDropper } from '@vueuse/core'
import { NButton, NColorPicker } from 'naive-ui'
import { watchEffect } from 'vue'
import WIcon from '../Icon/index.vue'

defineOptions({
  name: 'WCompUIColorPicker',
})

defineProps<ICompUIColorPickerProps>()

const inputValue = defineModel<string>('value')
const showValue = defineModel<boolean>('show', { default: false })

const { open, sRGBHex, isSupported } = useEyeDropper()

function onChooseColor(sRGB: string) {
  inputValue.value = sRGB
  showValue.value = false
}

watchEffect(() => {
  if (!isSupported.value) return
  if (sRGBHex.value) {
    // TODO now only sRGB
    onChooseColor(sRGBHex.value)
  }
})
</script>

<template>
  <NColorPicker v-model:value="inputValue" v-model:show="showValue" show-preview>
    <template v-if="eyeDropper" #action>
      <NButton text :disabled="!isSupported" @click="open()">
        <template #icon>
          <WIcon icon="mdi:eyedropper" />
        </template>
      </NButton>
    </template>
  </NColorPicker>
</template>
