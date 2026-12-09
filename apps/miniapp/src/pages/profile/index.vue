<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '我的',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})
</script>

<template>
  <PageShell title="我的" subtitle="构建信息与设置位">
    <view class="placeholder">
      <text>我的占位。后续放构建信息 / 设置入口。</text>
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
