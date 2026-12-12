<script setup lang="ts">
import type { MiniAppAuthError } from '@/api/auth'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, ref } from 'wevu'
import { isOpaqueRuntimeSupported, loginWithOpaque, toMiniAppAuthError } from '@/api/auth'
import { getAccessToken, getRememberedUserName } from '@/api/auth-token'
import {
  loginWithWechat,
  loginWithWechatPhone,
  MiniAppWechatError,
  parsePhoneNumberEvent,
  toMiniAppWechatError,
} from '@/api/wechat'
import PageShell from '@/components/PageShell/index.vue'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { HOME_ROUTE, shouldLeaveLogin } from './guard'
import { describeWechatError } from './wechat-error'

definePageJson({
  // 静态标题只是冷启动占位；运行期由 usePageTitle 按当前语言覆盖。
  navigationBarTitleText: '登录',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

interface WdInputEvent {
  detail?: { value?: string }
}

interface WdSwitchEvent {
  detail?: { value?: boolean }
}

interface GetPhoneNumberEvent {
  detail?: { code?: string; errMsg?: string; errno?: number }
}

const { themeClass } = useTheme()

// 导航栏标题：登录页不是 tab 页，标题与 PageShell 的「账号登录」分开（更短的页面名）。
usePageTitle('miniapp.login.title', '登录')

// 运行期能力探测（DevTools / 真机恒为 false，见 src/api/auth.ts 文件头）：
// 不在 setup 里 await 任何 WASM 加载，页面本身始终可渲染。
const opaqueSupported = isOpaqueRuntimeSupported()

const userName = ref('')
const password = ref('')
// 记住我只存用户名（不存明文口令）。默认开启，与 admin 的表单默认一致。
const rememberMe = ref(true)
const loading = ref(false)
const errorMessage = ref('')

// 微信登录：`wx.login` 已绑定 → 直接进首页；未绑定 → 页面状态里的 bindTicket
// 换手机号（**不落 storage**，一次性、5 分钟）。
const wechatLoading = ref(false)
const wechatMessage = ref('')
const bindTicket = ref('')
const phoneStepVisible = computed(() => bindTicket.value !== '')

const withWechatNotice = computed(() =>
  phoneStepVisible.value
    ? t(
        'miniapp.auth.wechatPhoneStep',
        '该微信尚未绑定账号：请点击「手机号快速验证」完成绑定并登录。',
      )
    : '',
)
const wechatLoginLabel = computed(() =>
  wechatLoading.value
    ? t('app.base.loading', '处理中…')
    : t('miniapp.auth.wechatLogin', '微信一键登录'),
)
const phoneLoginLabel = computed(() => t('miniapp.auth.wechatPhone', '手机号快速验证'))
const wechatSectionTitle = computed(() => t('miniapp.auth.wechatTitle', '微信登录'))

const pageTitle = computed(() => t('form.app.auth.tab.account', '账号登录'))
const pageSubtitle = computed(() =>
  t('miniapp.auth.subtitle', '微信登录 / 手机号快速验证 / 账号密码登录'),
)
const userNamePlaceholder = computed(() => t('app.base.userName', '用户名'))
const passwordPlaceholder = computed(() => t('app.base.password', '密码'))
const rememberLabel = computed(() => t('form.app.auth.remember', '记住我'))
const submitLabel = computed(() =>
  loading.value ? t('comp.base.loading', '登录中…') : t('app.base.signin', '登 录'),
)
// 语言包里没有小程序专属的错误文案：先用调用方 fallback，报告里统一登记（miniapp.auth.*）。
const unsupportedNotice = computed(() =>
  t(
    'miniapp.auth.opaqueUnsupportedShort',
    '当前小程序运行时不支持 OPAQUE（缺少 WebAssembly / 安全随机数），提交将无法完成登录。',
  ),
)

onLoad(() => {
  // 已登录用户不应停在登录页（例如从 profile 退出失败后回退）。
  if (shouldLeaveLogin({ accessToken: getAccessToken(), route: '/pages/login/index' })) {
    wx.reLaunch({ url: HOME_ROUTE })
    return
  }

  const remembered = getRememberedUserName()
  if (remembered) userName.value = remembered
})

function handleUserNameInput(event: WdInputEvent) {
  userName.value = event?.detail?.value ?? ''
}

function handlePasswordInput(event: WdInputEvent) {
  password.value = event?.detail?.value ?? ''
}

function handleRememberChange(event: WdSwitchEvent) {
  const next = event?.detail?.value
  rememberMe.value = typeof next === 'boolean' ? next : !rememberMe.value
}

function describeAuthError(error: MiniAppAuthError): string {
  switch (error.code) {
    case 'OPAQUE_RUNTIME_UNSUPPORTED':
      return t(
        'miniapp.auth.opaqueUnsupported',
        '当前小程序运行时不支持 OPAQUE 登录（缺少 WebAssembly / 安全随机数）。请在管理端网页登录，或等后端为小程序开放专用登录通道。',
      )
    case 'SERVER_SECURITY_BLOCKED':
      return t(
        'miniapp.auth.serverBlocked',
        '服务端安全策略（设备校验 / 人机验证 / 请求签名）尚未为小程序开放，登录请求被拒绝。',
      )
    case 'SERVER_KEY_MISMATCH':
      return t(
        'miniapp.auth.serverKeyMismatch',
        '服务端静态公钥不匹配，请检查 VITE_SERVER_STATIC_PUBLIC_KEY 是否与当前后端 AUTH_OPAQUE_SECRET 同源。',
      )
    case 'MISSING_CONFIG':
      return t('miniapp.auth.missingConfig', '构建缺少 VITE_SERVER_STATIC_PUBLIC_KEY。')
    case 'INVALID_CREDENTIALS':
      return t('app.ajax.401', '用户名或密码错误。')
    case 'CLIENT_MISMATCH':
    case 'CLIENT_NOT_ALLOWED':
      return t(
        'miniapp.auth.clientNotAllowed',
        '当前小程序端尚未开放该登录入口（服务端端白名单仅允许 admin-web / admin-desktop），请等待后续版本。',
      )
    case 'SESSION_ABSOLUTE_EXPIRED':
    case 'RT_REUSE_DETECTED':
      return t('miniapp.auth.sessionEnded', '会话已结束，请重新登录。')
    case 'DUPLICATE_SIGN_IN':
      return t('miniapp.auth.duplicateSignIn', '已结束本设备旧会话，请重新登录。')
    default:
      return error.message
  }
}

function showWechatError(error: MiniAppWechatError) {
  const copy = describeWechatError(error, t)
  if (copy.clearBindTicket) bindTicket.value = ''
  wechatMessage.value = copy.message
}

async function handleWechatLogin() {
  if (wechatLoading.value) return

  wechatMessage.value = ''
  wechatLoading.value = true
  try {
    const outcome = await loginWithWechat()
    if (outcome.status === 'bound') {
      bindTicket.value = ''
      wx.reLaunch({ url: HOME_ROUTE })
      return
    }

    // 未绑定 openid：bindTicket 只放页面状态（不落 storage），下一步手机号验证一次性消费。
    bindTicket.value = outcome.bindTicket
  } catch (error) {
    showWechatError(toMiniAppWechatError(error))
  } finally {
    wechatLoading.value = false
  }
}

async function completePhoneLogin(phoneCode: string) {
  wechatLoading.value = true
  try {
    await loginWithWechatPhone({
      phoneCode,
      ...(bindTicket.value ? { bindTicket: bindTicket.value } : {}),
    })
    bindTicket.value = ''
    wechatMessage.value = ''
    wx.reLaunch({ url: HOME_ROUTE })
  } catch (error) {
    showWechatError(toMiniAppWechatError(error))
  } finally {
    wechatLoading.value = false
  }
}

/**
 * `<button open-type="getPhoneNumber">` 回调：`detail.code` 一次性；拒绝 / 额度不足 /
 * 其他失败都只更新提示，不清 bindTicket（用户可再点一次）。
 */
async function handleGetPhoneNumber(event: GetPhoneNumberEvent) {
  if (wechatLoading.value) return

  const parsed = parsePhoneNumberEvent(event?.detail)
  if (parsed.kind === 'denied') {
    showWechatError(new MiniAppWechatError('WX_PHONE_DENIED', 'getPhoneNumber:fail user deny'))
    return
  }
  if (parsed.kind === 'quota_exhausted') {
    showWechatError(new MiniAppWechatError('WX_PHONE_QUOTA_EXHAUSTED', 'phone quota exhausted'))
    return
  }
  if (parsed.kind === 'failed') {
    showWechatError(new MiniAppWechatError('WX_PHONE_FAILED', parsed.reason))
    return
  }

  await completePhoneLogin(parsed.code)
}

async function handleLogin() {
  if (loading.value) return

  errorMessage.value = ''

  if (!userName.value.trim() || !password.value) {
    errorMessage.value = t('miniapp.auth.missingCredentials', '请输入用户名和密码。')
    return
  }

  loading.value = true
  try {
    await loginWithOpaque({
      userName: userName.value,
      password: password.value,
      rememberMe: rememberMe.value,
    })
    wx.reLaunch({ url: HOME_ROUTE })
  } catch (error) {
    errorMessage.value = describeAuthError(toMiniAppAuthError(error))
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <PageShell :class="themeClass" :title="pageTitle" :subtitle="pageSubtitle">
    <view class="login">
      <view class="login__card login__card--wechat">
        <text class="login__label">{{ wechatSectionTitle }}</text>

        <view class="login__actions login__actions--first">
          <wd-button type="primary" block :disabled="wechatLoading" @click="handleWechatLogin">
            {{ wechatLoginLabel }}
          </wd-button>
        </view>

        <view class="login__actions">
          <button
            class="login__phone-button"
            open-type="getPhoneNumber"
            :disabled="wechatLoading"
            @getphonenumber="handleGetPhoneNumber"
          >
            {{ phoneLoginLabel }}
          </button>
        </view>

        <text v-if="phoneStepVisible" class="login__notice">{{ withWechatNotice }}</text>
        <text v-if="wechatMessage" class="login__error">{{ wechatMessage }}</text>
      </view>

      <view class="login__card">
        <view class="login__field">
          <text class="login__label">{{ userNamePlaceholder }}</text>
          <wd-input
            :model-value="userName"
            :placeholder="userNamePlaceholder"
            clearable
            @input="handleUserNameInput"
          />
        </view>

        <view class="login__field">
          <text class="login__label">{{ passwordPlaceholder }}</text>
          <wd-input
            :model-value="password"
            :placeholder="passwordPlaceholder"
            password
            clearable
            @input="handlePasswordInput"
          />
        </view>

        <view class="login__row">
          <text class="login__remember">{{ rememberLabel }}</text>
          <wd-switch :model-value="rememberMe" @change="handleRememberChange" />
        </view>

        <view class="login__actions">
          <wd-button type="primary" block :disabled="loading" @click="handleLogin">
            {{ submitLabel }}
          </wd-button>
        </view>

        <text v-if="errorMessage" class="login__error">{{ errorMessage }}</text>
      </view>

      <text v-if="!opaqueSupported" class="login__notice">{{ unsupportedNotice }}</text>
    </view>
  </PageShell>
</template>

<style>
.login {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.login__card {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.login__field {
  margin-bottom: 28rpx;
}

.login__label {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
}

.login__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8rpx;
}

.login__remember {
  color: var(--app-text-secondary);
  font-size: 28rpx;
}

.login__actions {
  margin-top: 40rpx;
}

.login__actions--first {
  margin-top: 24rpx;
}

.login__phone-button {
  width: 100%;
  margin: 0;
  padding: 20rpx 0;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  background-color: var(--app-surface);
  color: var(--app-text);
  font-size: 30rpx;
  line-height: 1.4;
}

.login__phone-button::after {
  border: none;
}

.login__error {
  display: block;
  margin-top: 24rpx;
  color: var(--app-danger);
  font-size: 26rpx;
  line-height: 1.6;
  word-break: break-all;
}

.login__notice {
  display: block;
  padding: 20rpx 24rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 16rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.6;
}
</style>
