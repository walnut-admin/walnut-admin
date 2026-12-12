<script setup lang="ts">
import type { IOtpType } from '@walnut/contract'
import type { AppAuthCapabilities } from '@/api/app-capabilities'
import type { MiniAppPasswordError } from '@/api/app-password'
import { OtpType } from '@walnut/contract'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, onUnload, ref } from 'wevu'
import { loadAppAuthCapabilities } from '@/api/app-capabilities'
import {
  changeAppPassword,
  sendPasswordReauthOtp,
  setAppPassword,
  verifyPasswordReauthOtp,
} from '@/api/app-password'
import { clearAuthSession } from '@/api/auth-token'
import PageShell from '@/components/PageShell/index.vue'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { guardProtectedPageOnShow, reLaunchToLogin } from '@/pages/login/guard'
import { describePasswordError } from '@/pages/login/password-error'

definePageJson({
  navigationBarTitleText: '账号密码',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

interface WdInputEvent {
  detail?: { value?: string }
}

const { themeClass } = useTheme()
usePageTitle('miniapp.password.title', '账号密码')

const capabilities = ref<AppAuthCapabilities | null>(null)
const capabilitiesState = ref<'loading' | 'unknown' | 'ready'>('loading')
const channel = ref<IOtpType>(OtpType.SMS)

// 设置密码（首次设置 / 重置）
const setCode = ref('')
const setPasswordValue = ref('')
const setSending = ref(false)
const setLoading = ref(false)
const setCountdown = ref(0)
const setMessage = ref('')
const setError = ref('')

// 修改密码
const currentPassword = ref('')
const changeNewPassword = ref('')
const changeLoading = ref(false)
const changeMessage = ref('')
const changeError = ref('')

let countdownTimer: ReturnType<typeof setInterval> | null = null

const passwordEnabled = computed(
  () => capabilitiesState.value !== 'ready' || capabilities.value?.password.enabled === true,
)
const channelLabel = computed(() =>
  channel.value === OtpType.EMAIL
    ? t('miniapp.auth.password.emailTab', '邮箱')
    : t('miniapp.auth.password.smsTab', '手机号'),
)
const sendLabel = computed(() => {
  if (setSending.value) return t('comp.base.loading', '发送中…')
  if (setCountdown.value > 0) {
    return `${t('miniapp.auth.otp.resend', '重新获取')} ${setCountdown.value}s`
  }
  return t('miniapp.auth.otp.send', '获取验证码')
})
const canSendSetCode = computed(
  () => passwordEnabled.value && !setSending.value && setCountdown.value === 0,
)
const canSubmitSet = computed(
  () =>
    passwordEnabled.value &&
    !setLoading.value &&
    setCode.value.trim().length > 0 &&
    setPasswordValue.value.length >= 8,
)
const canSubmitChange = computed(
  () =>
    passwordEnabled.value &&
    !changeLoading.value &&
    currentPassword.value.length > 0 &&
    changeNewPassword.value.length >= 8,
)

onLoad(() => {
  void refreshCapabilities()
})

onShow(() => {
  guardProtectedPageOnShow()
})

onUnload(() => {
  stopCountdown()
})

async function refreshCapabilities() {
  const value = await loadAppAuthCapabilities()
  capabilities.value = value
  capabilitiesState.value = value ? 'ready' : 'unknown'
}

function stopCountdown() {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

function tickSetCountdown() {
  setCountdown.value = Math.max(0, setCountdown.value - 1)
  if (setCountdown.value === 0) stopCountdown()
}

function startCountdown() {
  stopCountdown()
  setCountdown.value = 60
  countdownTimer = setInterval(tickSetCountdown, 1000)
}

function switchChannel(next: IOtpType) {
  if (channel.value === next) return
  channel.value = next
  setCode.value = ''
  setError.value = ''
}

function handleSetCodeInput(event: WdInputEvent) {
  setCode.value = event?.detail?.value ?? ''
}

function handleSetPasswordInput(event: WdInputEvent) {
  setPasswordValue.value = event?.detail?.value ?? ''
}

function handleCurrentPasswordInput(event: WdInputEvent) {
  currentPassword.value = event?.detail?.value ?? ''
}

function handleChangePasswordInput(event: WdInputEvent) {
  changeNewPassword.value = event?.detail?.value ?? ''
}

async function handleSendSetCode() {
  if (!canSendSetCode.value) return

  setMessage.value = ''
  setError.value = ''
  setSending.value = true
  try {
    await sendPasswordReauthOtp(channel.value)
    setMessage.value = t('miniapp.auth.otp.sent', '验证码已发送，请查收。')
    startCountdown()
  } catch (error) {
    setError.value = describePasswordError(error as MiniAppPasswordError, t).message
  } finally {
    setSending.value = false
  }
}

/** 设置/修改成功后服务端已撤销全部会话：本地清态并回登录页用新口令登录 */
function completeAndRelogin(messageKey: string, fallback: string) {
  clearAuthSession()
  wx.showToast({ title: t(messageKey, fallback), icon: 'success', duration: 1500 })
  setTimeout(reLaunchToLogin, 800)
}

async function handleSetPassword() {
  if (!canSubmitSet.value) return

  setMessage.value = ''
  setError.value = ''
  setLoading.value = true
  try {
    const ticket = await verifyPasswordReauthOtp({
      type: channel.value,
      verifyCode: setCode.value,
    })
    await setAppPassword({
      password: setPasswordValue.value,
      reauthToken: ticket.reauthToken,
    })
    completeAndRelogin('miniapp.auth.password.setDone', '密码已设置，请用新密码登录。')
  } catch (error) {
    setError.value = describePasswordError(error as MiniAppPasswordError, t).message
  } finally {
    setLoading.value = false
  }
}

async function handleChangePassword() {
  if (!canSubmitChange.value) return

  changeMessage.value = ''
  changeError.value = ''
  changeLoading.value = true
  try {
    await changeAppPassword({
      currentPassword: currentPassword.value,
      newPassword: changeNewPassword.value,
    })
    completeAndRelogin('miniapp.auth.password.changeDone', '密码已修改，请用新密码登录。')
  } catch (error) {
    changeError.value = describePasswordError(error as MiniAppPasswordError, t).message
  } finally {
    changeLoading.value = false
  }
}
</script>

<template>
  <PageShell
    :class="themeClass"
    :title="t('miniapp.password.title', '账号密码')"
    :subtitle="t('miniapp.password.subtitle', '设置或修改登录密码')"
  >
    <view class="password">
      <text v-if="!passwordEnabled" class="password__notice">
        {{ t('miniapp.auth.password.channelDisabled', '密码登录未开通，请联系管理员。') }}
      </text>

      <template v-else>
        <view class="password__card">
          <text class="password__title">
            {{ t('miniapp.auth.password.setTitle', '设置密码') }}
          </text>
          <text class="password__hint">
            {{ t('miniapp.auth.password.setHint', '首次设置会向已验证的手机号或邮箱发送验证码。') }}
          </text>

          <view class="password__tabs">
            <view
              class="password__tab"
              :class="{ 'password__tab--active': channel === OtpType.SMS }"
              @tap="switchChannel(OtpType.SMS)"
            >
              {{ t('miniapp.auth.password.smsTab', '手机号') }}
            </view>
            <view
              class="password__tab"
              :class="{ 'password__tab--active': channel === OtpType.EMAIL }"
              @tap="switchChannel(OtpType.EMAIL)"
            >
              {{ t('miniapp.auth.password.emailTab', '邮箱') }}
            </view>
          </view>

          <view class="password__field">
            <text class="password__label">{{ channelLabel }}</text>
            <view class="password__code-row">
              <view class="password__code-input">
                <wd-input
                  :model-value="setCode"
                  :placeholder="t('miniapp.auth.otp.codePlaceholder', '请输入验证码')"
                  clearable
                  @input="handleSetCodeInput"
                />
              </view>
              <view
                class="password__send"
                :class="{ 'password__send--disabled': !canSendSetCode }"
                @tap="handleSendSetCode"
              >
                {{ sendLabel }}
              </view>
            </view>
          </view>

          <view class="password__field">
            <text class="password__label">{{ t('miniapp.auth.password.newLabel', '新密码') }}</text>
            <wd-input
              :model-value="setPasswordValue"
              :placeholder="t('miniapp.auth.password.newPlaceholder', '8-128 个字符')"
              password
              clearable
              @input="handleSetPasswordInput"
            />
          </view>

          <wd-button type="primary" block :disabled="!canSubmitSet" @click="handleSetPassword">
            {{ t('miniapp.auth.password.setSubmit', '设置密码') }}
          </wd-button>

          <text v-if="setMessage" class="password__message">{{ setMessage }}</text>
          <text v-if="setError" class="password__error">{{ setError }}</text>
        </view>

        <view class="password__card">
          <text class="password__title">
            {{ t('miniapp.auth.password.changeTitle', '修改密码') }}
          </text>
          <text class="password__hint">
            {{ t('miniapp.auth.password.changeHint', '修改后其它设备会退出登录。') }}
          </text>

          <view class="password__field">
            <text class="password__label">
              {{ t('miniapp.auth.password.currentLabel', '当前密码') }}
            </text>
            <wd-input
              :model-value="currentPassword"
              :placeholder="t('miniapp.auth.password.currentPlaceholder', '请输入当前密码')"
              password
              clearable
              @input="handleCurrentPasswordInput"
            />
          </view>

          <view class="password__field">
            <text class="password__label">{{ t('miniapp.auth.password.newLabel', '新密码') }}</text>
            <wd-input
              :model-value="changeNewPassword"
              :placeholder="t('miniapp.auth.password.newPlaceholder', '8-128 个字符')"
              password
              clearable
              @input="handleChangePasswordInput"
            />
          </view>

          <wd-button
            type="primary"
            block
            :disabled="!canSubmitChange"
            @click="handleChangePassword"
          >
            {{ t('miniapp.auth.password.changeSubmit', '修改密码') }}
          </wd-button>

          <text v-if="changeMessage" class="password__message">{{ changeMessage }}</text>
          <text v-if="changeError" class="password__error">{{ changeError }}</text>
        </view>
      </template>
    </view>
  </PageShell>
</template>

<style>
.password {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.password__card {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.password__title {
  display: block;
  color: var(--app-text);
  font-size: 32rpx;
  font-weight: 600;
}

.password__hint {
  display: block;
  margin-top: 8rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.6;
}

.password__tabs {
  display: flex;
  gap: 12rpx;
  margin: 24rpx 0;
}

.password__tab {
  flex: 1;
  padding: 14rpx 0;
  border: 1rpx solid var(--app-border);
  border-radius: 12rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
  text-align: center;
}

.password__tab--active {
  border-color: var(--app-primary, #4f6ef7);
  color: var(--app-primary, #4f6ef7);
  font-weight: 600;
}

.password__field {
  margin-bottom: 24rpx;
}

.password__label {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
}

.password__code-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.password__code-input {
  flex: 1;
  min-width: 0;
}

.password__send {
  flex: none;
  padding: 18rpx 24rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 12rpx;
  color: var(--app-text);
  font-size: 26rpx;
  white-space: nowrap;
}

.password__send--disabled {
  opacity: 0.45;
}

.password__notice {
  display: block;
  padding: 20rpx 24rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 16rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
}

.password__message {
  display: block;
  margin-top: 20rpx;
  color: var(--app-text-secondary);
  font-size: 24rpx;
}

.password__error {
  display: block;
  margin-top: 20rpx;
  color: var(--app-danger);
  font-size: 26rpx;
  line-height: 1.6;
}
</style>
