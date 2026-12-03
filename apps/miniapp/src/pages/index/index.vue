<script setup lang="ts">
import type { Fn } from '@walnut/types'
import { Locale, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { stripApiPrefix } from '@walnut/utils/sign-raw'
import { onMounted, ref } from 'vue'
import { httpClient } from '@/http/taro-client'

// 零业务内容的自证页：三个值分别来自共享 contract / types / utils，一个值来自真实后端。
const appName = 'Walnut Mini'
const locale = Locale.zh_CN
// 共享纯函数的真实输出（与 Web 端同一份实现，不是写死的说明文案）。
const backendPath = stripApiPrefix('/w/v1/system/locale/message/zh_CN', 'w', '1')
// 纯类型包的示范：`Fn<number, string>` 来自 @walnut/types，构建期被擦除、零运行时。
const formatCount: Fn<number, string> = (count) => `${count} 条`

const successCode = WalnutAdminConstAppResponseCode.SUCCESS
const messageCount = ref<number | null>(null)
const requestError = ref('')

onMounted(async () => {
  try {
    const messages = await httpClient.get<Record<string, string | null>>({
      url: `/system/locale/message/${locale}`,
    })
    messageCount.value = Object.keys(messages).length
  } catch (error) {
    // 后端未启动 / 开发者工具 urlCheck 未关时走这里；页面本身仍然可渲染。
    requestError.value = error instanceof Error ? error.message : String(error)
  }
})
</script>

<template>
  <view class="page">
    <view class="hero">
      <text class="title">{{ appName }}</text>
      <text class="subtitle">Taro 4.3 + Webpack5 + Vue 3 骨架</text>
    </view>

    <view class="facts">
      <view class="fact">
        <text class="label">共享 contract</text>
        <text class="value">Locale.{{ locale }} = {{ locale }}</text>
      </view>
      <view class="fact">
        <text class="label">共享 utils</text>
        <text class="value">{{ backendPath }}</text>
      </view>
      <view class="fact">
        <text class="label">共享 types</text>
        <text class="value">{{ formatCount(messageCount ?? 0) }}</text>
      </view>
      <view class="fact">
        <text class="label">业务成功码</text>
        <text class="value">{{ successCode }}</text>
      </view>
      <view class="fact">
        <text class="label">后端语言包</text>
        <text v-if="requestError" class="value error">失败：{{ requestError }}</text>
        <text v-else-if="messageCount === null" class="value">加载中…</text>
        <text v-else class="value">{{ messageCount }} 条</text>
      </view>
    </view>
  </view>
</template>

<style>
.page {
  min-height: 100vh;
  padding: 48rpx 32rpx;
}

.title {
  display: block;
  font-size: 48rpx;
  font-weight: 700;
}

.subtitle {
  display: block;
  margin-top: 12rpx;
  color: #94a3b8;
}

.facts {
  margin-top: 48rpx;
}

.fact {
  margin-bottom: 24rpx;
  padding: 24rpx;
  border: 1rpx solid #334155;
  border-radius: 16rpx;
  background-color: #1e293b;
}

.label {
  display: block;
  margin-bottom: 8rpx;
  font-size: 24rpx;
  color: #94a3b8;
}

.value {
  display: block;
  font-family: monospace;
  word-break: break-all;
}

.error {
  color: #fca5a5;
}
</style>
