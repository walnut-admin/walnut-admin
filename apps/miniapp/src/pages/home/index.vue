<script setup lang="ts">
import type { Fn } from '@walnut/types'
import { Locale } from '@walnut/contract'
import { stripApiPrefix } from '@walnut/utils/sign-raw'
import { definePageJson } from 'weapp-vite/json'
import { onMounted, ref } from 'wevu'
import { getLocaleMessages } from '@/api/locale'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '首页',
  // 本地组件用 JSON 宏显式登记组件的输出路径。weapp-vite 也会从 script setup 的
  // import 补全同名项；显式写出来是仓库纪律，且不依赖自动推断。
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

type LoadStatus = 'loading' | 'success' | 'error'

const status = ref<LoadStatus>('loading')
const messageCount = ref(0)
const sampleKeys = ref<string[]>([])
const errorMessage = ref('')

// --- 共享层探针（Batch 2 的验收面之一）---
// `@walnut/contract` 路由常量、`@walnut/utils` 子路径、`@walnut/types` 类型三者都走
// resolve.conditions 的 `source` 条件直接吃源码，不再需要旧构建链的 alias hack。
const apiPathProbe = stripApiPrefix('/w/v1/system/locale/message/zh_CN', 'w', 1)
const upper: Fn<string, string> = (value) => value.toUpperCase()
const fnProbe = upper('walnut')
// 构建期 env：页面直接展示，便于在 DevTools 里确认注入了哪个基址（不写死地址）。
const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

async function loadLocaleMessages() {
  status.value = 'loading'
  errorMessage.value = ''

  try {
    const messages = await getLocaleMessages(Locale.zh_CN)
    const keys = Object.keys(messages)
    messageCount.value = keys.length
    sampleKeys.value = keys.slice(0, 3)
    status.value = 'success'
  } catch (error) {
    // 后端未起 / 域名未配置 / 业务码失败都落到这里：页面保持可读，不白屏（L1 判据）。
    status.value = 'error'
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

onMounted(() => {
  void loadLocaleMessages()
})
</script>

<template>
  <PageShell title="首页" subtitle="weapp-vite + wevu 骨架">
    <view class="card">
      <text class="card__title">共享层探针</text>
      <text class="card__line">stripApiPrefix → {{ apiPathProbe }}</text>
      <text class="card__line">Fn 类型示范 → {{ fnProbe }}</text>
      <text class="card__line">API base → {{ apiBaseURL }}</text>
    </view>

    <view class="card">
      <text class="card__title">后端语言包（{{ Locale.zh_CN }}）</text>
      <text v-if="status === 'loading'" class="card__line">加载中…</text>
      <text v-else-if="status === 'error'" class="card__line card__line--error">
        加载失败：{{ errorMessage }}
      </text>
      <template v-else>
        <text class="card__line">共 {{ messageCount }} 条消息</text>
        <text class="card__line">示例 key：{{ sampleKeys.join('、') }}</text>
      </template>
      <button v-if="status === 'error'" class="card__retry" @click="loadLocaleMessages">
        重试
      </button>
    </view>
  </PageShell>
</template>

<style>
.card {
  margin-top: 24rpx;
  padding: 24rpx;
  border: 1rpx solid #334155;
  border-radius: 16rpx;
  background-color: #1e293b;
}

.card__title {
  display: block;
  margin-bottom: 12rpx;
  color: #f8fafc;
  font-size: 30rpx;
  font-weight: 600;
}

.card__line {
  display: block;
  margin-top: 8rpx;
  color: #cbd5e1;
  font-size: 26rpx;
  word-break: break-all;
}

.card__line--error {
  color: #fca5a5;
}

.card__retry {
  margin-top: 16rpx;
  color: #0f172a;
  font-size: 26rpx;
}
</style>
