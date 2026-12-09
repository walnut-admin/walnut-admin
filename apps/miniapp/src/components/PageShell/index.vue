<script setup lang="ts">
defineProps<{
  title: string
  subtitle?: string
}>()
</script>

<template>
  <view class="page-shell">
    <view class="page-shell__header">
      <text class="page-shell__title">{{ title }}</text>
      <text v-if="subtitle" class="page-shell__subtitle">{{ subtitle }}</text>
    </view>
    <view class="page-shell__body">
      <slot />
    </view>
  </view>
</template>
