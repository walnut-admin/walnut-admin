<script setup lang="ts">
import type { Fn } from '@walnut/types'
import { Locale } from '@walnut/contract'
import { stripApiPrefix } from '@walnut/utils/sign-raw'
import { definePageJson } from 'weapp-vite/json'
import { computed, onMounted, ref } from 'wevu'
import { getLocaleMessages } from '@/api/locale'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '首页',
  // 本地组件用 JSON 宏显式登记组件的输出路径（D18：页面必须直引 index.vue，
  // 且 import 本身不生成 usingComponents）。Wot UI 的 `wd-*` 由 resolver 登记。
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
    // 错误态只用页面内文本，不引入全局 toast / 弹窗。
    status.value = 'error'
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}

onMounted(() => {
  void loadLocaleMessages()
})

// 刷新按钮的文案同时承担加载 / 错误态提示：不用 Wot UI 的 `loading` 态，
// 因为其内部对象形式 v-bind 会被小程序构建忽略、导致 spinner 视觉降级（D20）。
const refreshLabel = computed(() => {
  if (status.value === 'loading') return '加载中…'
  if (status.value === 'error') return '重试'
  return '刷新'
})
</script>

<template>
  <PageShell title="首页" subtitle="weapp-vite + wevu + Wot UI">
    <view class="flex flex-col gap-6">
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
        <view class="mt-4">
          <!-- 加载态用 disabled + 文案表达（避免 Wot UI 内部对象 v-bind 的 spinner 降级，D20）；
               错误态文案切到「重试」。 -->
          <wd-button
            size="small"
            type="primary"
            :disabled="status === 'loading'"
            @click="loadLocaleMessages"
          >
            {{ refreshLabel }}
          </wd-button>
        </view>
      </view>

      <view>
        <text class="section__title">共享层探针</text>
        <wd-cell-group border>
          <wd-cell title="stripApiPrefix" :value="apiPathProbe" />
          <wd-cell title="Fn 类型示范" :value="fnProbe" />
          <wd-cell title="API base" layout="vertical" value-align="left">
            <!-- 演示 --wot-* → Tailwind 设计 token 的映射（D5），只映射用到的语义色。 -->
            <text class="text-sm text-wot-text-secondary">{{ apiBaseURL }}</text>
          </wd-cell>
        </wd-cell-group>
      </view>
    </view>
  </PageShell>
</template>

<style>
.card {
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

.section__title {
  display: block;
  margin-bottom: 16rpx;
  color: #94a3b8;
  font-size: 26rpx;
}
</style>
