<script setup lang="ts">
import type { PasswordChannel } from './password-controller'
import type { WdInputEvent } from '@/types/wot-events'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, onUnload, ref } from 'wevu'
import { clearAuthSession } from '@/api/auth-token'
import {
  changeOpaquePassword,
  getOpaquePasswordStatusAPI,
  MiniAppOpaqueError,
  opaqueReauthOtpSendAPI,
  opaqueReauthOtpVerifyAPI,
  setOpaquePasswordWithReauthTicket,
} from '@/api/opaque'
import { OTP_RESEND_SECONDS } from '@/api/otp'
import PageShell from '@/components/PageShell/index.vue'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { guardProtectedPageOnShow, reLaunchToLogin } from '@/pages/login/guard'
import { describePasswordError } from '@/pages/login/password-error'
import { readWotInputValue } from '@/utils/wot-event'
import { createPasswordController } from './password-controller'

/**
 * 账号密码设置 / 修改页（OPAQUE 客户端走 WXWebAssembly 适配）。
 *
 * - 口令可用（status.usable=true）：旧口令 reauth → change-password；
 * - 未设置 / 需重置（resetRequired / set=false）：已验证邮箱 / 手机号 OTP 取票 → register；
 * - 新口令经本地策略 + 服务端口令强度（SHA-1 前缀 k-anonymity）检查；
 * - 成功后服务端撤销全部会话，客户端清本地会话并回登录页。
 */

definePageJson({
  navigationBarTitleText: '账号密码',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
usePageTitle('miniapp.password.title', '账号密码')

const done = ref(false)
const countdown = ref(0)
let countdownTimer: ReturnType<typeof setInterval> | null = null

const controller = createPasswordController({
  getStatus: () => getOpaquePasswordStatusAPI(),
  changePassword: (input) => changeOpaquePassword(input),
  sendReauthOtp: (type) => opaqueReauthOtpSendAPI({ type }),
  verifyReauthOtp: (type, verifyCode) => opaqueReauthOtpVerifyAPI({ type, verifyCode }),
  setPasswordWithTicket: (input) => setOpaquePasswordWithReauthTicket(input),
  onDone: () => {
    done.value = true
    clearAuthSession()
    wx.showToast({
      title:
        controller.mode.value === 'change'
          ? t('miniapp.password.changeDone', '密码已修改，请重新登录。')
          : t('miniapp.password.setDone', '密码已设置，请重新登录。'),
      icon: 'success',
      duration: 1500,
    })
    setTimeout(reLaunchToLogin, 900)
  },
})

const {
  statusState,
  mode,
  channel,
  currentPassword,
  newPassword,
  verifyCode,
  sendingOtp,
  submitting,
  phase,
  otpMessage,
  errorCode,
  error,
  canSendOtp,
  canSubmitChange,
  canSubmitSet,
  load,
  setChannel,
  setCurrentPassword,
  setNewPassword,
  setVerifyCode,
  sendOtp,
  submitChange,
  submitSet,
} = controller

onLoad(() => {
  void load()
})

onShow(() => {
  guardProtectedPageOnShow()
})

onUnload(() => {
  stopCountdown()
})

function stopCountdown(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

function startCountdown(): void {
  stopCountdown()
  countdown.value = OTP_RESEND_SECONDS
  countdownTimer = setInterval(() => {
    countdown.value = Math.max(0, countdown.value - 1)
    if (countdown.value === 0) stopCountdown()
  }, 1000)
}

function handleCurrentPasswordInput(event: WdInputEvent): void {
  setCurrentPassword(readWotInputValue(event))
}

function handleNewPasswordInput(event: WdInputEvent): void {
  setNewPassword(readWotInputValue(event))
}

function handleCodeInput(event: WdInputEvent): void {
  setVerifyCode(readWotInputValue(event))
}

function switchChannel(next: PasswordChannel): void {
  if (sendingOtp.value || submitting.value) return
  setChannel(next)
}

function retryStatus(): void {
  void load()
}

async function handleSendOtp(): Promise<void> {
  if (countdown.value > 0) return
  const ok = await sendOtp()
  if (ok) startCountdown()
}

async function handleSubmitChange(): Promise<void> {
  await submitChange()
}

async function handleSubmitSet(): Promise<void> {
  await submitSet()
}

const pageTitle = computed(() => t('miniapp.password.title', '账号密码'))
const pageSubtitle = computed(() =>
  mode.value === 'change'
    ? t('miniapp.password.subtitleChange', '修改当前账号的登录密码')
    : t('miniapp.password.subtitleSet', '通过已验证的邮箱或手机号设置登录密码'),
)
const loadingLabel = computed(() => t('miniapp.password.loading', '正在加载口令状态…'))
const retryLabel = computed(() => t('miniapp.password.retry', '重试'))
const changeTitle = computed(() => t('miniapp.password.changeTitle', '修改密码'))
const setTitle = computed(() => t('miniapp.password.setTitle', '设置密码'))
const currentPasswordLabel = computed(() => t('miniapp.password.currentPassword', '当前密码'))
const currentPasswordPlaceholder = computed(() =>
  t('miniapp.password.currentPasswordPlaceholder', '请输入当前密码'),
)
const newPasswordLabel = computed(() => t('miniapp.password.newPassword', '新密码'))
const newPasswordPlaceholder = computed(() =>
  t('miniapp.password.newPasswordPlaceholder', '请输入 8-80 位新密码'),
)
const codeLabel = computed(() => t('miniapp.password.code', '验证码'))
const codePlaceholder = computed(() => t('miniapp.password.codePlaceholder', '请输入验证码'))
const emailTabLabel = computed(() => t('miniapp.auth.password.emailTab', '邮箱'))
const smsTabLabel = computed(() => t('miniapp.auth.password.smsTab', '手机号'))
const sendLabel = computed(() => {
  if (sendingOtp.value) return t('comp.base.loading', '发送中…')
  if (countdown.value > 0) {
    return `${t('miniapp.auth.otp.resend', '重新获取')} ${countdown.value}s`
  }
  return t('miniapp.auth.otp.send', '获取验证码')
})
const sendDisabled = computed(() => !canSendOtp.value || countdown.value > 0)
const changeSubmitLabel = computed(() =>
  submitting.value
    ? t('comp.base.loading', '处理中…')
    : t('miniapp.password.changeSubmit', '确认修改'),
)
const setSubmitLabel = computed(() =>
  submitting.value
    ? t('comp.base.loading', '处理中…')
    : t('miniapp.password.setSubmit', '确认设置'),
)
const otpSentLabel = computed(() => t('miniapp.auth.otp.sent', '验证码已发送，请查收。'))
const errorMessage = computed(() => {
  if (errorCode.value === null) return ''
  return describePasswordError(new MiniAppOpaqueError(errorCode.value, error.value), t).message
})
const doneLabel = computed(() => t('miniapp.password.done', '操作成功，正在返回登录…'))
</script>

<template>
  <PageShell :class="themeClass" :title="pageTitle" :subtitle="pageSubtitle" :show-scan="false">
    <view class="password-page">
      <view class="password-page__card">
        <text v-if="statusState === 'loading'" class="password-page__notice">{{
          loadingLabel
        }}</text>

        <template v-else-if="statusState === 'failed'">
          <text class="password-page__error">{{ errorMessage || error }}</text>
          <view class="password-page__actions">
            <wd-button type="primary" block @click="retryStatus">{{ retryLabel }}</wd-button>
          </view>
        </template>

        <template v-else-if="phase === 'done'">
          <text class="password-page__notice">{{ doneLabel }}</text>
        </template>

        <template v-else-if="mode === 'change'">
          <text class="password-page__label">{{ changeTitle }}</text>
          <view class="password-page__field">
            <text class="password-page__label">{{ currentPasswordLabel }}</text>
            <wd-input
              :model-value="currentPassword"
              :placeholder="currentPasswordPlaceholder"
              password
              clearable
              @input="handleCurrentPasswordInput"
            />
          </view>
          <view class="password-page__field">
            <text class="password-page__label">{{ newPasswordLabel }}</text>
            <wd-input
              :model-value="newPassword"
              :placeholder="newPasswordPlaceholder"
              password
              clearable
              @input="handleNewPasswordInput"
            />
          </view>
          <view class="password-page__actions">
            <wd-button
              type="primary"
              block
              :disabled="submitting || !canSubmitChange"
              @click="handleSubmitChange"
            >
              {{ changeSubmitLabel }}
            </wd-button>
          </view>
          <text v-if="errorMessage" class="password-page__error">{{ errorMessage }}</text>
        </template>

        <template v-else>
          <text class="password-page__label">{{ setTitle }}</text>

          <view class="password-page__tabs">
            <view
              class="password-page__tab"
              :class="{ 'password-page__tab--active': channel === 'email' }"
              @tap="switchChannel('email')"
            >
              {{ emailTabLabel }}
            </view>
            <view
              class="password-page__tab"
              :class="{ 'password-page__tab--active': channel === 'sms' }"
              @tap="switchChannel('sms')"
            >
              {{ smsTabLabel }}
            </view>
          </view>

          <view class="password-page__field">
            <text class="password-page__label">{{ codeLabel }}</text>
            <view class="password-page__code-row">
              <view class="password-page__code-input">
                <wd-input
                  :model-value="verifyCode"
                  :placeholder="codePlaceholder"
                  clearable
                  @input="handleCodeInput"
                />
              </view>
              <view
                class="password-page__send"
                :class="{ 'password-page__send--disabled': sendDisabled }"
                @tap="handleSendOtp"
              >
                {{ sendLabel }}
              </view>
            </view>
          </view>

          <view class="password-page__field">
            <text class="password-page__label">{{ newPasswordLabel }}</text>
            <wd-input
              :model-value="newPassword"
              :placeholder="newPasswordPlaceholder"
              password
              clearable
              @input="handleNewPasswordInput"
            />
          </view>

          <view class="password-page__actions">
            <wd-button
              type="primary"
              block
              :disabled="submitting || !canSubmitSet"
              @click="handleSubmitSet"
            >
              {{ setSubmitLabel }}
            </wd-button>
          </view>

          <text v-if="otpMessage === 'sent'" class="password-page__notice">{{ otpSentLabel }}</text>
          <text v-if="errorMessage" class="password-page__error">{{ errorMessage }}</text>
        </template>
      </view>
    </view>
  </PageShell>
</template>

<style>
.password-page {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.password-page__card {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.password-page__field {
  margin-bottom: 28rpx;
}

.password-page__label {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
}

.password-page__tabs {
  display: flex;
  gap: 12rpx;
  margin-top: 20rpx;
  margin-bottom: 28rpx;
}

.password-page__tab {
  flex: 1;
  padding: 16rpx 0;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  color: var(--app-text-secondary);
  font-size: 28rpx;
  text-align: center;
}

.password-page__tab--active {
  border-color: var(--app-primary, #4f6ef7);
  color: var(--app-primary, #4f6ef7);
  font-weight: 600;
}

.password-page__code-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.password-page__code-input {
  flex: 1;
  min-width: 0;
}

.password-page__send {
  flex: none;
  padding: 18rpx 24rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 12rpx;
  color: var(--app-text);
  font-size: 26rpx;
  white-space: nowrap;
}

.password-page__send--disabled {
  opacity: 0.45;
}

.password-page__actions {
  margin-top: 40rpx;
}

.password-page__notice {
  display: block;
  margin-top: 24rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
  line-height: 1.6;
}

.password-page__error {
  display: block;
  margin-top: 24rpx;
  color: var(--app-danger);
  font-size: 26rpx;
  line-height: 1.6;
  word-break: break-all;
}
</style>
