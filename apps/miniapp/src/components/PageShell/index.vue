<script setup lang="ts">
import { usePageTransition } from '@/composables/usePageTransition'

defineProps<{
  title: string
  subtitle?: string
}>()

// 过渡名来自可注入配置（src/transitions/page-transition.ts），默认 fade；
// 页面不传 prop、不写死名字，后续菜单接口可统一改写 routeNames。
const { transitionClass } = usePageTransition()
</script>

<template>
  <view class="page-shell" :class="transitionClass">
    <view class="page-shell__header">
      <text class="page-shell__title">{{ title }}</text>
      <text v-if="subtitle" class="page-shell__subtitle">{{ subtitle }}</text>
    </view>
    <view class="page-shell__body">
      <slot />
    </view>
  </view>
</template>
