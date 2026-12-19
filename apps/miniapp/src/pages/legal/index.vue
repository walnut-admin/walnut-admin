<script setup lang="ts">
import type { LoginAgreementKind } from '@/pages/login/otp-login'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, ref } from 'wevu'
import PageShell from '@/components/PageShell/index.vue'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { isLoginAgreementKind, LOGIN_AGREEMENT_URLS } from '@/pages/login/otp-login'

/**
 * 用户协议 / 隐私政策 web-view 页。
 *
 * 只接受 `kind` 枚举并从构建期校验过的 `LOGIN_AGREEMENT_URLS` 取地址 —— 绝不从 query
 * 读取任意 URL（避免开放重定向 / 钓鱼页）。地址需在微信公众平台「业务域名」登记后才能
 * 被 web-view 打开；未配置时保持安全文字兜底（正常入口不会展示链接）。
 */

definePageJson({
  navigationBarTitleText: '协议与政策',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
usePageTitle('miniapp.legal.title', '协议与政策')

const kind = ref<LoginAgreementKind | null>(null)

onLoad((query: Record<string, string | undefined>) => {
  kind.value = isLoginAgreementKind(query?.kind) ? query.kind : null
})

const url = computed(() => (kind.value === null ? '' : LOGIN_AGREEMENT_URLS[kind.value]))
const title = computed(() =>
  kind.value === 'privacyPolicy'
    ? t('miniapp.legal.privacyPolicy', '隐私政策')
    : t('miniapp.legal.userAgreement', '用户协议'),
)
const fallbackHint = computed(() =>
  t(
    'miniapp.legal.unavailable',
    '当前未配置协议页面地址，请前往应用或官网查看《用户协议》与《隐私政策》。',
  ),
)
</script>

<template>
  <view class="legal-root">
    <web-view v-if="url" :src="url" />
    <PageShell
      v-else
      :class="themeClass"
      :title="title"
      :subtitle="fallbackHint"
      :show-scan="false"
    >
      <view class="legal">
        <text class="legal__hint">{{ fallbackHint }}</text>
      </view>
    </PageShell>
  </view>
</template>

<style>
.legal-root {
  min-height: 100vh;
}

.legal {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.legal__hint {
  color: var(--app-text-secondary);
  font-size: 26rpx;
  line-height: 1.6;
}
</style>
