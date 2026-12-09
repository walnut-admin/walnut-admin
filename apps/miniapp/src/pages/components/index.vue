<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '组件',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})
</script>

<template>
  <PageShell title="组件" subtitle="Wot UI 演示页">
    <view class="placeholder">
      <text>组件占位。Batch 3 接入 Wot UI 与 Tailwind 4。</text>
    </view>
  </PageShell>
</template>

<style>
.placeholder {
  padding: 24rpx;
  border: 1rpx solid #334155;
  border-radius: 16rpx;
  background-color: #1e293b;
  color: #cbd5e1;
}
</style>
