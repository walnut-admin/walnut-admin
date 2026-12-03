<script lang="ts" setup>
import type { IconifyIconLoaderAbort } from '@iconify/vue'
import type { ICompUIIconProps } from './types'
import { Icon, iconLoaded, loadIcons } from '@iconify/vue'
import { NSkeleton } from 'naive-ui'
import { computed, onUnmounted, ref, watch } from 'vue'

defineOptions({
  name: 'WCompUIIcon',
})

const props = withDefaults(defineProps<ICompUIIconProps>(), { inline: true })

// Variable to store function to cancel loading
const loader = ref<IconifyIconLoaderAbort>()

// Icon status
const loaded = ref<boolean>()

/**
 * 尺寸：`size`（px）优先，其次 `width` / `height`，最后 16。
 *
 * 原 admin 版把 px 除以 `user-preference.getFontSize` 再输出 rem —— 宿主把根字号设成
 * 同一个数，渲染结果仍是等量 px。base 不再依赖宿主 store，直接输出 px，视觉等价。
 */
const getSize = computed(() => {
  const raw = props.size ?? props.width ?? props.height ?? 16

  const px =
    typeof raw === 'number' ? raw : Number.parseFloat(String(raw).replace(/[^0-9.]/g, '')) || 16

  return `${px}px`
})

// Function to check if icon data is available
function check(icon: string) {
  const isLoaded = (loaded.value = iconLoaded(icon))

  // Cancel old loder
  if (loader.value) {
    loader.value()
    loader.value = undefined
  }

  if (!isLoaded) {
    loader.value = loadIcons([icon], () => {
      loaded.value = iconLoaded(icon)
    })
  }
}

watch(
  () => props.icon,
  (v) => {
    check(v as string)
  },
  { immediate: true },
)

onUnmounted(() => {
  if (loader.value) loader.value()
})
</script>

<template>
  <NSkeleton
    v-if="!loaded"
    :animated="false"
    circle
    :width="getSize"
    :height="getSize"
    class="inline-block"
  />
  <Icon v-else v-bind="props" :height="getSize" :width="getSize" />
</template>

<style scoped>
svg {
  outline: none !important;
}
</style>
