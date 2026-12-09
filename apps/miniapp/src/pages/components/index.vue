<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { ref } from 'wevu'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '组件',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

// 演示页只依赖本地状态，不发网络请求。
const clickCount = ref(0)
const inputValue = ref('')
const switchValue = ref(true)
const tagVisible = ref(true)

function handleButtonClick() {
  clickCount.value += 1
}
</script>

<template>
  <PageShell title="组件" subtitle="Wot UI 组件演示（仅本地状态）">
    <view class="flex flex-col gap-6">
      <view class="demo-card p-4">
        <text class="demo-card__title">wd-button</text>
        <view class="flex flex-wrap gap-3">
          <wd-button size="small" @click="handleButtonClick">主要按钮</wd-button>
          <wd-button size="small" type="success" variant="plain">成功</wd-button>
          <wd-button size="small" type="danger" variant="soft">危险</wd-button>
        </view>
        <text class="demo-card__hint">已点击 {{ clickCount }} 次</text>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-cell / wd-cell-group</text>
        <wd-cell-group border>
          <wd-cell title="框架" value="weapp-vite + wevu" />
          <wd-cell title="样式" value="Tailwind 4 + Wot UI 主题" />
          <wd-cell title="说明" label="单元格只做静态展示，点击不跳转" value="demo" clickable />
        </wd-cell-group>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-input</text>
        <wd-input v-model="inputValue" placeholder="输入点什么" clearable />
        <text class="demo-card__hint">当前值：{{ inputValue || '（空）' }}</text>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-switch</text>
        <view class="flex items-center gap-4">
          <wd-switch v-model="switchValue" />
          <text class="demo-card__hint">当前：{{ switchValue ? '开' : '关' }}</text>
        </view>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-tag</text>
        <view class="flex flex-wrap items-center gap-3">
          <wd-tag type="primary">主要</wd-tag>
          <wd-tag type="success" variant="dark">成功</wd-tag>
          <wd-tag type="warning" variant="plain">警告</wd-tag>
          <wd-tag v-if="tagVisible" type="danger" closable @close="tagVisible = false">
            可关闭
          </wd-tag>
          <wd-button v-else size="small" variant="text" @click="tagVisible = true">
            恢复标签
          </wd-button>
        </view>
      </view>
    </view>
  </PageShell>
</template>

<style>
.demo-card {
  border: 1rpx solid #334155;
  border-radius: 16rpx;
  background-color: #1e293b;
}

.demo-card__title {
  display: block;
  margin-bottom: 16rpx;
  color: #f8fafc;
  font-size: 30rpx;
  font-weight: 600;
}

.demo-card__hint {
  display: block;
  margin-top: 16rpx;
  color: #94a3b8;
  font-size: 24rpx;
}
</style>
