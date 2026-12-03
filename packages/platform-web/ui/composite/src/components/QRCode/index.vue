<script lang="ts" setup>
import type { Fn } from '@walnut/types/universal'
import type { ICompExtraQRCodeProps } from './types'
import { useIntervalFn } from '@vueuse/core'
import WTransition from '@walnut/ui-motion/components/Transition/index'
import { NButton, NQrCode, NResult } from 'naive-ui'
import { ref } from 'vue'

defineOptions({
  name: 'WCompExtraQRCode',
})

const {
  expireSeconds,
  size = 100,
  padding = 12,
  expiredText = '',
  refreshText = '',
  successText = '',
} = defineProps<ICompExtraQRCodeProps>()

const emits = defineEmits<{ refresh: [callback: Fn] }>()

const count = ref(0)

const { pause, isActive, resume } = useIntervalFn(
  () => {
    count.value++

    if (count.value > expireSeconds!) {
      count.value = 0
      pause()
    }
  },
  1000,
  {
    immediateCallback: expireSeconds !== undefined,
  },
)

function onRefresh() {
  emits('refresh', resume)
}
</script>

<template>
  <div
    class="relative"
    :style="{ height: `${size + padding * 2}px`, width: `${size + padding * 2}px` }"
  >
    <NQrCode
      :value="url"
      alt="QR Code"
      class="transition transition-all"
      :class="[{ 'blur-sm brightness-80 contrast-50': !isActive || success }]"
      :size="size"
      :padding="padding"
      :style="{ height: `${size + padding * 2}px`, width: `${size + padding * 2}px` }"
    />

    <WTransition appear>
      <div class="abs-center">
        <template v-if="!isActive">
          <div class="mb-2 whitespace-nowrap text-gray-200 font-bold">
            {{ expiredText }}
          </div>

          <NButton size="tiny" type="info" round @click="onRefresh">
            {{ refreshText }}
          </NButton>
        </template>

        <NResult
          v-if="success"
          size="small"
          status="success"
          :description="successText"
          class="text-gray-100"
        />
      </div>
    </WTransition>
  </div>
</template>
