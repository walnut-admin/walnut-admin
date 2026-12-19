<script setup lang="ts">
import type { MiniAppStepUpState } from '@/http/business/step-up'
import type { WdInputEvent } from '@/types/wot-events'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, onUnload, ref } from 'wevu'
import { sendSecurityCodeAPI, verifySensitiveAPI } from '@/api/sensitive'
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
import { readWotInputValue } from '@/utils/wot-event'

/**
 * 40119（敏感操作 step-up）验证页（miniapp）。
 *
 * Round7 P0：服务端已下线「15 分钟设备级授权后无票重放」。本页按 40119 `meta` 的
 * `level / operationType / challengeId / availableMethods` 采集验证码，调
 * `POST /security/sensitive/verify` 换一次性 `{ ticket, expiresAt }`；成功后结清
 * `StepUpPort`，runtime 自动带 `X-Sign-Ticket` 重放目标请求一次（消费即焚）。
 *
 * - 可用方式来自服务端（mfa → TOTP / 备用码；sms / email 先发码到安全身份）；
 * - 验证失败停留在本页可重试（challenge 不消费）；取消 / 返回 / 卸载 → false 不重放；
 * - 重放后仍 40119 → stepUp 预算耗尽，不再弹页、不再循环（需用户重新发起操作）。
 */
definePageJson({
  navigationBarTitleText: '二次验证',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

type StepUpMethod = 'mfa' | 'sms' | 'email'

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

const METHOD_LABELS: Readonly<Record<StepUpMethod, string>> = {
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
const selectedMethod = ref<StepUpMethod | null>(null)
const code = ref('')
const sending = ref(false)
const sent = ref(false)
const busy = ref(false)
const errorMessage = ref('')

const methods = computed<StepUpMethod[]>(() => {
  const list = state.value?.challenge.availableMethods ?? []
  return list.filter(
    (method): method is StepUpMethod => method === 'mfa' || method === 'sms' || method === 'email',
  )
})

onLoad(() => {
  state.value = readMiniAppStepUpState()
  const preferred = state.value?.challenge.preferredMethod
  if (preferred === 'mfa' || preferred === 'sms' || preferred === 'email') {
    selectedMethod.value = preferred
  }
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

const challengeMissing = computed(() => {
  const challengeId = state.value?.challenge.challengeId
  return typeof challengeId !== 'string' || challengeId === ''
})

function selectMethod(method: StepUpMethod): void {
  if (busy.value) return
  selectedMethod.value = method
  code.value = ''
  sent.value = false
  errorMessage.value = ''
}

function onCodeInput(event: WdInputEvent): void {
  code.value = readWotInputValue(event)
}

async function sendCode(): Promise<void> {
  const method = selectedMethod.value
  if (sending.value || busy.value || (method !== 'sms' && method !== 'email')) return
  sending.value = true
  errorMessage.value = ''
  try {
    await sendSecurityCodeAPI(method)
    sent.value = true
  } catch {
    sent.value = false
    errorMessage.value = '验证码发送失败，请稍后重试'
  } finally {
    sending.value = false
  }
}

async function submit(): Promise<void> {
  const active = state.value
  const method = selectedMethod.value
  if (active === null || method === null || busy.value) return

  const challengeId = active.challenge.challengeId
  if (typeof challengeId !== 'string' || challengeId === '') {
    errorMessage.value = '验证请求已失效，请返回上一页重新操作'
    return
  }

  const credential = code.value.trim()
  if (credential === '') {
    errorMessage.value = '请输入验证码'
    return
  }

  // 短信 / 邮箱必须先发码（与 admin VerifyAuth 同一 `send-code` 端点）；
  // 未点发码直接提交时由这里补发一次并提示用户查收，不静默失败。
  if (method !== 'mfa' && !sent.value) {
    await sendCode()
    if (!sent.value) return
    return
  }

  busy.value = true
  errorMessage.value = ''
  try {
    const issued = await verifySensitiveAPI({
      level: active.challenge.level,
      operationType: active.challenge.operationType,
      method,
      credential,
      challengeId,
    })
    if (typeof issued?.ticket !== 'string' || issued.ticket === '') {
      throw new Error('missing sensitive ticket')
    }
    resolveMiniAppStepUp(active.id, { ticket: issued.ticket, expiresAt: issued.expiresAt })
    state.value = null
    goBack()
  } catch {
    // 验证码错 / challenge 失效：停在验证步可重试（40119 → 重新发起操作获得新 challenge）
    errorMessage.value = '验证失败，请检查验证码后重试'
    busy.value = false
  }
}

function goBack(): void {
  const pages = getCurrentPages()
  if (pages.length > 1) {
    wx.navigateBack({ delta: 1 })
    return
  }
  wx.reLaunch({ url: '/pages/home/index' })
}

function cancel(): void {
  if (busy.value) return
  busy.value = true
  if (state.value !== null) {
    resolveMiniAppStepUp(state.value.id, false)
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
        </view>

        <text v-if="challengeMissing" class="step-up__error" data-testid="step-up-expired">
          验证请求已失效，请返回上一页重新操作。
        </text>

        <template v-else>
          <view class="step-up__methods">
            <view
              v-for="method in methods"
              :key="method"
              class="step-up__method"
              :class="{ 'step-up__method--active': selectedMethod === method }"
              :data-testid="`step-up-method-${method}`"
              @tap="selectMethod(method)"
            >
              <text class="step-up__method-label">{{ METHOD_LABELS[method] }}</text>
            </view>
          </view>

          <view v-if="selectedMethod !== null" class="step-up__field">
            <wd-input
              :model-value="code"
              :placeholder="
                selectedMethod === 'mfa' ? '请输入 MFA 验证码 / 备用码' : '请输入验证码'
              "
              clearable
              data-testid="step-up-code"
              @input="onCodeInput"
            />
            <view v-if="selectedMethod !== 'mfa'" class="step-up__send-row">
              <wd-button
                size="small"
                :disabled="sending || busy"
                data-testid="step-up-send"
                @click="sendCode"
              >
                {{ sent ? '重新发送验证码' : '发送验证码' }}
              </wd-button>
            </view>
            <text v-if="sent" class="step-up__hint">验证码已发送，请查收后输入。</text>
          </view>

          <text v-if="errorMessage !== ''" class="step-up__error" data-testid="step-up-error">
            {{ errorMessage }}
          </text>

          <view class="step-up__actions">
            <wd-button
              type="primary"
              block
              :disabled="busy || sending || selectedMethod === null || code.trim() === ''"
              data-testid="step-up-submit"
              @click="submit"
            >
              {{ busy ? '验证中…' : '验证并继续' }}
            </wd-button>
            <wd-button block :disabled="busy" data-testid="step-up-cancel" @click="cancel">
              暂不继续
            </wd-button>
          </view>
        </template>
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

.step-up__methods {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
  margin-top: 28rpx;
}

.step-up__method {
  padding: 16rpx 28rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 999rpx;
  color: var(--app-text);
  font-size: 26rpx;
}

.step-up__method--active {
  border-color: #0ea5e9;
  background-color: rgba(14, 165, 233, 0.12);
  color: #0ea5e9;
}

.step-up__field {
  margin-top: 24rpx;
}

.step-up__send-row {
  margin-top: 20rpx;
}

.step-up__hint {
  display: block;
  margin-top: 16rpx;
  color: var(--app-text-secondary);
  font-size: 24rpx;
  line-height: 1.65;
}

.step-up__error {
  display: block;
  margin-top: 20rpx;
  color: #ef4444;
  font-size: 24rpx;
  line-height: 1.6;
}

.step-up__actions {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  margin-top: 36rpx;
}
</style>
