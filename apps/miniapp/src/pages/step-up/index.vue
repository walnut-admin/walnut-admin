<script setup lang="ts">
import type { MiniAppStepUpState } from '@/http/business/step-up'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, onUnload, ref } from 'wevu'
import PageShell from '@/components/PageShell/index.vue'
import {
  MINIAPP_STEP_UP_FALLBACK_MESSAGE,
  MINIAPP_STEP_UP_TITLE,
  readMiniAppStepUpState,
  resolveMiniAppStepUp,
} from '@/http/business/step-up'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { guardProtectedPageOnShow } from '@/pages/login/guard'

/**
 * 40119（敏感操作 step-up）可操作指引页（miniapp）。
 *
 * 只承接 `StepUpPort` 打开的那一次挑战；不采集验证码 / 不做 `/security/sensitive/verify`
 * （native 无 VerifyAuth 凭据采集 UI；凭证验证仍由 Web 管理面或后续专门页面承接）。页面只提供
 * 两个明确选择：
 * - 「我已验证，继续」→ 结清 `true` → runtime 用 stepUp 预算**重放原请求 1 次**（仍 40119 则不再弹）；
 * - 「暂不继续」/ 返回 → 结清 `false` → 不重放，错误由调用页面 inline 呈现；
 * - 页面关闭（onUnload）自动按 `false` 结清，避免请求悬挂 / 静默成功。
 */
definePageJson({
  navigationBarTitleText: '二次验证',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const OPERATION_LABELS: Readonly<Record<string, string>> = {
  password_change: '修改密码',
  email_change: '变更邮箱',
  email_bind: '绑定邮箱',
  email_status_toggle: '邮箱状态变更',
  phone_change: '变更手机号',
  phone_bind: '绑定手机号',
  phone_status_toggle: '手机号状态变更',
  identity_manage: '管理登录身份',
  user_admin_manage: '管理员敏感操作',
}

const METHOD_LABELS: Readonly<Record<string, string>> = {
  password: '账号密码',
  sms: '短信验证码',
  email: '邮箱验证码',
  mfa: 'MFA 验证码',
}

const LEVEL_LABELS: Readonly<Record<string, string>> = {
  basic: '基础',
  account_critical: '账号安全',
  financial: '资金安全',
  admin_critical: '管理员安全',
}

const { themeClass } = useTheme()
usePageTitle('miniapp.stepUp.title', MINIAPP_STEP_UP_TITLE)

const state = ref<MiniAppStepUpState | null>(null)
const busy = ref(false)

onLoad(() => {
  state.value = readMiniAppStepUpState()
})

onShow(() => {
  guardProtectedPageOnShow()
})

onUnload(() => {
  // 未点按钮直接返回 / 被重定向：按取消结清，绝不让 StepUpPort 悬空。
  if (state.value !== null) resolveMiniAppStepUp(state.value.id, false)
})

const operationLabel = computed(() => {
  const operationType = state.value?.challenge.operationType
  return operationType === undefined ? '' : (OPERATION_LABELS[operationType] ?? operationType)
})

const levelLabel = computed(() => {
  const level = state.value?.challenge.level
  return level === undefined ? '' : (LEVEL_LABELS[level] ?? level)
})

const methodsLabel = computed(() => {
  const methods = state.value?.challenge.availableMethods ?? []
  if (methods.length === 0) return '按服务端提示完成验证'
  return methods.map((method) => METHOD_LABELS[method] ?? method).join(' / ')
})

const preferredLabel = computed(() => {
  const preferred = state.value?.challenge.preferredMethod
  return preferred === undefined ? '' : (METHOD_LABELS[preferred] ?? preferred)
})

function goBack(): void {
  const pages = getCurrentPages()
  if (pages.length > 1) {
    wx.navigateBack({ delta: 1 })
    return
  }
  wx.reLaunch({ url: '/pages/home/index' })
}

function finish(ok: boolean): void {
  if (busy.value) return
  busy.value = true
  if (state.value !== null) {
    resolveMiniAppStepUp(state.value.id, ok)
    state.value = null
  }
  goBack()
}
</script>

<template>
  <view class="step-up-root">
    <PageShell
      :class="themeClass"
      :title="MINIAPP_STEP_UP_TITLE"
      :subtitle="state === null ? '没有待处理的验证请求' : '本次敏感操作需要先完成二次验证'"
      :show-scan="false"
    >
      <view v-if="state === null" class="step-up step-up--empty" data-testid="step-up-empty">
        <text class="step-up__hint">验证请求已结束或已过期，请返回上一页重新操作。</text>
        <view class="step-up__actions">
          <wd-button block @click="goBack">返回</wd-button>
        </view>
      </view>

      <view v-else class="step-up" data-testid="step-up-page">
        <text class="step-up__message">{{ MINIAPP_STEP_UP_FALLBACK_MESSAGE }}</text>
        <view class="step-up__meta">
          <view class="step-up__row">
            <text class="step-up__label">操作类型</text>
            <text class="step-up__value">{{ operationLabel }}</text>
          </view>
          <view class="step-up__row">
            <text class="step-up__label">安全等级</text>
            <text class="step-up__value">{{ levelLabel }}</text>
          </view>
          <view class="step-up__row">
            <text class="step-up__label">可用方式</text>
            <text class="step-up__value">{{ methodsLabel }}</text>
          </view>
          <view v-if="preferredLabel !== ''" class="step-up__row">
            <text class="step-up__label">推荐方式</text>
            <text class="step-up__value">{{ preferredLabel }}</text>
          </view>
        </view>
        <text class="step-up__hint">
          请按服务端提示完成敏感操作验证（与登录 MFA / 40115
          是不同流程，不能共用验证码）。完成后点击「我已验证，继续」，本次操作只会重试一次；若仍未通过，将直接提示失败而不会再次弹窗。
        </text>
        <view class="step-up__actions">
          <wd-button type="primary" block :disabled="busy" @click="finish(true)">
            我已验证，继续
          </wd-button>
          <wd-button block :disabled="busy" @click="finish(false)">暂不继续</wd-button>
        </view>
      </view>
    </PageShell>
  </view>
</template>

<style>
.step-up-root {
  min-height: 100vh;
}

.step-up {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.step-up__message {
  display: block;
  color: var(--app-text);
  font-size: 30rpx;
  font-weight: 600;
  line-height: 1.6;
}

.step-up__meta {
  margin-top: 24rpx;
  padding: 20rpx 24rpx;
  border-radius: 16rpx;
  background-color: rgba(14, 165, 233, 0.08);
}

.step-up__row {
  display: flex;
  justify-content: space-between;
  padding: 10rpx 0;
}

.step-up__label {
  color: var(--app-text-secondary);
  font-size: 26rpx;
}

.step-up__value {
  color: var(--app-text);
  font-size: 26rpx;
}

.step-up__hint {
  display: block;
  margin-top: 24rpx;
  color: var(--app-text-secondary);
  font-size: 24rpx;
  line-height: 1.65;
}

.step-up__actions {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  margin-top: 36rpx;
}
</style>
