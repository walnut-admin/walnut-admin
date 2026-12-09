<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '首页',
  // 本地组件用 JSON 宏显式登记组件的输出路径。weapp-vite 也会从 script setup 的
  // import 补全同名项；显式写出来是仓库纪律，且不依赖自动推断。
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})
</script>

<template>
  <PageShell title="首页" subtitle="weapp-vite + wevu 骨架">
    <view class="placeholder">
      <text>首页占位。Batch 2 接入共享契约与请求层。</text>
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
