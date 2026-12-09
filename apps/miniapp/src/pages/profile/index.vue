<script setup lang="ts">
import { Locale, SystemEndpointRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { definePageJson } from 'weapp-vite/json'
import PageShell from '@/components/PageShell/index.vue'

definePageJson({
  navigationBarTitleText: '我的',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

// 构建信息全部来自构建期注入：contract 常量在编译期被内联，env 来自 .env / 环境变量。
const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL
const buildMode = import.meta.env.MODE
const isProd = import.meta.env.PROD
const localeMessageRoute = SystemEndpointRoutes.LOCALE_MESSAGE
const locales = `${Locale.zh_CN} / ${Locale.en_US}`
const successCode = WalnutAdminConstAppResponseCode.SUCCESS
</script>

<template>
  <PageShell title="我的" subtitle="构建信息与后续设置位">
    <view class="flex flex-col gap-6">
      <view>
        <text class="section__title">共享契约（@walnut/contract）</text>
        <wd-cell-group border>
          <wd-cell title="语言包路由" :value="localeMessageRoute" />
          <wd-cell title="语言" :value="locales" />
          <wd-cell title="成功响应码" :value="`${successCode}`" />
        </wd-cell-group>
      </view>

      <view>
        <text class="section__title">构建环境</text>
        <wd-cell-group border>
          <wd-cell title="构建模式" :value="buildMode" />
          <wd-cell title="生产包" :value="isProd ? '是' : '否'" />
          <wd-cell title="API base" layout="vertical" value-align="left">
            <text class="text-sm text-wot-text-secondary">{{ apiBaseURL }}</text>
          </wd-cell>
        </wd-cell-group>
      </view>

      <view class="note-card">
        <text class="note-card__title">迁移说明</text>
        <text class="note-card__line">
          当前为旧框架 → weapp-vite 迁移的 Batch 3：Wot UI 2.3.2（实验兼容层）与 Tailwind 4
          已接入；旧框架依赖与构建链在后续批次移除。
        </text>
        <text class="note-card__line">
          「设置」入口为占位，后续在这里放账号 / 主题 / 调试开关。
        </text>
        <view class="mt-4">
          <wd-tag type="warning" variant="light">迁移进行中</wd-tag>
        </view>
      </view>
    </view>
  </PageShell>
</template>

<style>
.section__title {
  display: block;
  margin-bottom: 16rpx;
  color: #94a3b8;
  font-size: 26rpx;
}

.note-card {
  padding: 24rpx;
  border: 1rpx dashed #475569;
  border-radius: 16rpx;
}

.note-card__title {
  display: block;
  margin-bottom: 12rpx;
  color: #f8fafc;
  font-size: 30rpx;
  font-weight: 600;
}

.note-card__line {
  display: block;
  margin-top: 8rpx;
  color: #94a3b8;
  font-size: 26rpx;
  line-height: 1.6;
}
</style>
