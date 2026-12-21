<script setup lang="ts">
import type { IOtpType } from '@walnut/contract'
import type { ErrorSeverity, SessionEndNotice } from '@walnut/error-presentation'
import type { LoginAgreementKind } from './otp-login'
import type { LoginMode } from './password-login'
import type { AppAuthCapabilities } from '@/api/app-capabilities'
import type { AuthCapabilities } from '@/api/auth-capabilities'
import type { WdInputEvent } from '@/types/wot-events'
import { WalnutAdminConstAppResponseCode as Code, OtpType } from '@walnut/contract'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onUnload, ref } from 'wevu'
import { loadAppAuthCapabilities, shouldShowWechatLogin } from '@/api/app-capabilities'
import { signout } from '@/api/auth'
import { isOpaqueLoginEnabled, loadAuthCapabilities } from '@/api/auth-capabilities'
import { clearAuthSession, decodeAccessTokenPayload, getAccessToken } from '@/api/auth-token'
import { ensureDeviceRegistered } from '@/api/device'
import { loginWithOpaque, toMiniAppOpaqueError } from '@/api/opaque'
import {
  isLoginIdentifierValid,
  loginWithOtp,
  OTP_RESEND_SECONDS,
  sendOtpCode,
  toMiniAppOtpError,
} from '@/api/otp'
import { ensureMiniAppSessionKeyAfterLogin } from '@/api/session-key'
import { loginWithWechat, toMiniAppWechatError } from '@/api/wechat'
import PageShell from '@/components/PageShell/index.vue'
import {
  clearMiniAppDeviceLoginNotice,
  consumeMiniAppDeviceLoginNotice,
} from '@/http/business/device-block'
import { resolveMiniAppErrorPresentation } from '@/http/business/error-presentation'
import {
  clearMiniAppSessionEndNotice,
  consumeMiniAppSessionEndNotice,
  subscribeMiniAppSessionEndNotice,
} from '@/http/business/session-end-notice'
import { MiniAppHttpError } from '@/http/http-client'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { refreshNavigation } from '@/navigation/navigation'
import { readWotInputValue } from '@/utils/wot-event'
import { HOME_ROUTE, shouldLeaveLogin } from './guard'
import { describeOtpError } from './otp-error'
import {
  canSendOtpCode,
  canSubmitOtpCode,
  LOGIN_AGREEMENT_URLS,
  nextOtpChannel,
  resolveInitialOtpChannel,
  resolveOtpChannels,
  tickCountdown,
} from './otp-login'
import { describePasswordError } from './password-error'
import {
  canSubmitPasswordLogin,
  isPasswordModeAvailable,
  resolveInitialLoginMode,
} from './password-login'
import {
  handleMfaSetupRequired,
  MFA_SETUP_REQUIRED_NOTICE,
  needsMfaSetupNotice,
  resolvePostLoginRoute,
} from './post-login'
import { describeWechatError } from './wechat-error'

definePageJson({
  // 静态标题只是冷启动占位；运行期由 usePageTitle 按当前语言覆盖。
  navigationBarTitleText: '登录',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()

// 导航栏标题：登录页不是 tab 页，标题与 PageShell 的「验证码登录」分开（更短的页面名）。
usePageTitle('miniapp.login.title', '登录')

const capabilities = ref<AppAuthCapabilities | null>(null)
const authCapabilities = ref<AuthCapabilities | null>(null)
/** `loading`：探测中（fail-open）；`unknown`：探测失败（fail-open）；`ready`：按开关渲染。 */
const capabilitiesState = ref<'loading' | 'unknown' | 'ready'>('loading')
const loginMode = ref<LoginMode>('otp')
const channel = ref<IOtpType>(OtpType.SMS)
const identifier = ref('')
const verifyCode = ref('')
const passwordValue = ref('')
const agreed = ref(false)
const sending = ref(false)
const loading = ref(false)
const passwordLoading = ref(false)
const countdown = ref(0)
const otpMessage = ref('')
const otpError = ref('')
const passwordError = ref('')
const setupRequiredNotice = ref('')
/**
 * 登录页一次性原因（内存态，不写 URL / 不落盘）：
 *   - `sessionEndNotice`：request 判定终态后由 `describeSessionEndNotice(meta, code)` 记录
 *     （40102 + revokeReason / 40109 / 40121 / 40123 / 40124 / 40127）；
 *   - `deviceLoginNotice`：设备页「退出登录」回登录页时记录（device-blocked / device-locked）。
 * 两者互斥展示（设备原因优先）；`onLoad` 消费一次，登录成功 / 关闭即清。
 */
const sessionEndNotice = ref<SessionEndNotice | null>(null)
const deviceLoginNotice = ref<'blocked' | 'locked' | null>(null)
let unsubscribeSessionEndNotice: (() => void) | null = null

// 基础 openid 登录：仅在 capabilities 开启 + 本地开关允许时渲染（默认不显示）。
const wechatLoading = ref(false)
const wechatMessage = ref('')

let countdownTimer: ReturnType<typeof setInterval> | null = null

const channels = computed(() => resolveOtpChannels(capabilities.value))
const activeChannel = computed(() => channels.value.find((item) => item.type === channel.value))
const hasSelectableChannel = computed(() => channels.value.some((item) => item.selectable))
const channelUnavailable = computed(
  () => capabilitiesState.value === 'ready' && !hasSelectableChannel.value,
)
const showWechat = computed(() => shouldShowWechatLogin(capabilities.value))
const showPasswordMode = computed(() => isPasswordModeAvailable(authCapabilities.value))

interface LoginPageNotice {
  readonly source: 'session-end' | 'device-blocked' | 'device-locked'
  readonly titleKey?: string
  readonly messageKey?: string
  readonly fallbackTitle: string
  readonly fallbackMessage: string
  readonly severity: ErrorSeverity
}

const loginNotice = computed<LoginPageNotice | null>(() => {
  if (deviceLoginNotice.value !== null) {
    const kind = deviceLoginNotice.value
    const resolution = resolveMiniAppErrorPresentation(kind === 'blocked' ? 40607 : 40606)
    const copy = resolution.copy
    const defaults =
      kind === 'blocked'
        ? { title: '设备已被禁用', message: '此设备已被管理员停用，暂时无法访问或登录。' }
        : { title: '设备已被锁定', message: '此设备已被管理员锁定，解锁后可重新检测并继续使用。' }
    return {
      source: kind === 'blocked' ? 'device-blocked' : 'device-locked',
      ...(copy.titleKey === undefined ? {} : { titleKey: copy.titleKey }),
      ...(copy.messageKey === undefined ? {} : { messageKey: copy.messageKey }),
      fallbackTitle: copy.fallbackTitle ?? defaults.title,
      fallbackMessage: copy.fallbackMessage ?? defaults.message,
      severity: resolution.severity,
    }
  }
  const notice = sessionEndNotice.value
  if (notice === null) return null
  return {
    source: 'session-end',
    titleKey: notice.titleKey,
    messageKey: notice.messageKey,
    fallbackTitle: notice.fallbackTitle,
    fallbackMessage: notice.fallback,
    severity: notice.severity,
  }
})

const loginNoticeTitle = computed(() => {
  const notice = loginNotice.value
  if (notice === null) return ''
  return notice.titleKey === undefined
    ? notice.fallbackTitle
    : t(notice.titleKey, notice.fallbackTitle)
})

const loginNoticeMessage = computed(() => {
  const notice = loginNotice.value
  if (notice === null) return ''
  return notice.messageKey === undefined
    ? notice.fallbackMessage
    : t(notice.messageKey, notice.fallbackMessage)
})

function dismissLoginNotice(): void {
  sessionEndNotice.value = null
  deviceLoginNotice.value = null
  clearMiniAppSessionEndNotice()
  clearMiniAppDeviceLoginNotice()
}

const identifierValid = computed(() => isLoginIdentifierValid(channel.value, identifier.value))
const codeValid = computed(() => verifyCode.value.trim().length > 0)

const canSend = computed(() =>
  canSendOtpCode({
    agreed: agreed.value,
    identifierValid: identifierValid.value,
    channelSelectable: activeChannel.value?.selectable === true,
    sending: sending.value,
    countdown: countdown.value,
  }),
)
const canSubmit = computed(() =>
  canSubmitOtpCode({
    agreed: agreed.value,
    identifierValid: identifierValid.value,
    codeValid: codeValid.value,
    channelSelectable: activeChannel.value?.selectable === true,
    loading: loading.value,
  }),
)
const canSubmitPassword = computed(() =>
  canSubmitPasswordLogin({
    agreed: agreed.value,
    identifier: identifier.value,
    password: passwordValue.value,
    loading: passwordLoading.value,
  }),
)

const pageTitle = computed(() => t('miniapp.login.title', '验证码登录'))
const pageSubtitle = computed(() =>
  loginMode.value === 'password'
    ? t('miniapp.auth.password.subtitle', '使用账号和密码登录')
    : t('miniapp.auth.otp.subtitle', '使用手机号或邮箱验证码登录'),
)
const otpTitle = computed(() => t('miniapp.auth.otp.title', '验证码登录'))
const passwordTitle = computed(() => t('miniapp.auth.password.title', '密码登录'))
const otpModeLabel = computed(() => t('miniapp.auth.otp.modeTab', '验证码登录'))
const passwordModeLabel = computed(() => t('miniapp.auth.password.modeTab', '密码登录'))
const passwordIdentifierLabel = computed(() =>
  t('miniapp.auth.password.identifierLabel', '账号 / 邮箱 / 手机号'),
)
const passwordIdentifierPlaceholder = computed(() =>
  t('miniapp.auth.password.identifierPlaceholder', '请输入账号、邮箱或手机号'),
)
const passwordPlaceholder = computed(() => t('miniapp.auth.password.placeholder', '请输入密码'))
const passwordLabel = computed(() => t('miniapp.auth.password.label', '密码'))
const passwordSubmitLabel = computed(() =>
  passwordLoading.value
    ? t('comp.base.loading', '登录中…')
    : t('miniapp.auth.password.login', '登 录'),
)
const smsTabLabel = computed(() => t('miniapp.auth.otp.tabSms', '手机验证码'))
const emailTabLabel = computed(() => t('miniapp.auth.otp.tabEmail', '邮箱验证码'))
const identifierPlaceholder = computed(() =>
  channel.value === OtpType.EMAIL
    ? t('miniapp.auth.otp.emailPlaceholder', '请输入邮箱')
    : t('miniapp.auth.otp.phonePlaceholder', '请输入手机号'),
)
const identifierLabel = computed(() =>
  channel.value === OtpType.EMAIL
    ? t('miniapp.auth.otp.emailLabel', '邮箱')
    : t('miniapp.auth.otp.phoneLabel', '手机号'),
)
const codePlaceholder = computed(() => t('miniapp.auth.otp.codePlaceholder', '请输入验证码'))
const codeLabel = computed(() => t('miniapp.auth.otp.codeLabel', '验证码'))
const sendLabel = computed(() => {
  if (sending.value) return t('comp.base.loading', '发送中…')
  if (countdown.value > 0) {
    return `${t('miniapp.auth.otp.resend', '重新获取')} ${countdown.value}s`
  }
  return t('miniapp.auth.otp.send', '获取验证码')
})
const submitLabel = computed(() =>
  loading.value ? t('comp.base.loading', '登录中…') : t('miniapp.auth.otp.login', '登 录'),
)
const channelDisabledNotice = computed(() =>
  t('miniapp.auth.otp.channelDisabled', '登录通道未开通，请联系管理员。'),
)
const channelNotConfiguredNotice = computed(() =>
  t('miniapp.auth.otp.channelNotConfigured', '该登录通道暂未配置发送服务，可能无法收到验证码。'),
)
const capabilitiesUnknownNotice = computed(() =>
  t('miniapp.auth.otp.capabilitiesUnknown', '服务状态未知，提交时以服务端校验为准。'),
)
const agreementText = computed(() =>
  t('miniapp.auth.otp.agreement', '我已阅读并同意《用户协议》与《隐私政策》'),
)
const wechatSectionTitle = computed(() => t('miniapp.auth.wechatTitle', '微信登录'))
const wechatLoginLabel = computed(() =>
  wechatLoading.value
    ? t('app.base.loading', '处理中…')
    : t('miniapp.auth.wechatLogin', '微信一键登录'),
)

const hasAgreementLink = computed(
  () => Boolean(LOGIN_AGREEMENT_URLS.userAgreement) || Boolean(LOGIN_AGREEMENT_URLS.privacyPolicy),
)
const userAgreementLabel = computed(() => t('miniapp.auth.otp.userAgreement', '《用户协议》'))
const privacyPolicyLabel = computed(() => t('miniapp.auth.otp.privacyPolicy', '《隐私政策》'))

onLoad(() => {
  // 已登录用户不应停在登录页（例如从 profile 退出失败后回退）。
  if (shouldLeaveLogin({ accessToken: getAccessToken(), route: '/pages/login/index' })) {
    wx.reLaunch({ url: HOME_ROUTE })
    return
  }

  // 一次性原因（内存态）：设备页退出的原因（同步可读）与会话终态原因（可能晚于登录页挂载才记录）。
  const deviceNotice = consumeMiniAppDeviceLoginNotice()
  if (deviceNotice !== null) deviceLoginNotice.value = deviceNotice
  const sessionNotice = consumeMiniAppSessionEndNotice()
  if (sessionNotice !== null) sessionEndNotice.value = sessionNotice
  unsubscribeSessionEndNotice?.()
  unsubscribeSessionEndNotice = subscribeMiniAppSessionEndNotice((notice) => {
    sessionEndNotice.value = notice
    // 已在页面展示 → 清 pending（只展示一次，不写 URL / 不落盘）。
    clearMiniAppSessionEndNotice()
  })

  void refreshCapabilities()
})

onUnload(() => {
  unsubscribeSessionEndNotice?.()
  unsubscribeSessionEndNotice = null
  stopCountdown()
})

async function refreshCapabilities() {
  // 统一能力探测要求已登记设备（x-device-id），首次进入登录页先完成设备登记；
  // 失败不阻塞（能力探测自身 fail-open，后续登录 / OPAQUE 入口会再 ensure）。
  try {
    await ensureDeviceRegistered()
  } catch {
    // ignore: capabilities 探测失败时按保守形状处理
  }
  const [value, unified] = await Promise.all([loadAppAuthCapabilities(), loadAuthCapabilities()])
  capabilities.value = value
  capabilitiesState.value = value ? 'ready' : 'unknown'
  authCapabilities.value = unified

  const initial = resolveInitialOtpChannel(value)
  if (initial) channel.value = initial
  loginMode.value = resolveInitialLoginMode({
    otpHasSelectableChannel: Boolean(initial),
    passwordAvailable: isOpaqueLoginEnabled(unified),
  })
}

function stopCountdown() {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

/**
 * 登录成功后的统一出口：按 AT payload 的 MFA 字段分流（不按 realm 硬编码）——
 * 已绑定未验证 → MFA 页；策略要求但尚未绑定 → 撤销会话并留在登录页提示首绑；
 * 否则回首页。
 */
async function finishLogin(accessToken: string) {
  // 登录成功：丢弃尚未关闭的登录页原因 banner（下一次会话结束再记录新的）。
  dismissLoginNotice()
  const payload = decodeAccessTokenPayload(accessToken)
  setupRequiredNotice.value = ''

  if (needsMfaSetupNotice(payload)) {
    // 移动端同口径：不自带 MFA 首绑 UI，撤销刚建立的会话并留在登录页提示去 Web 账号中心，
    // 避免带着「所有业务端点都会 40114」的会话进首页。
    await handleMfaSetupRequired({
      signout,
      clearSession: clearAuthSession,
      notify: () => {
        setupRequiredNotice.value = MFA_SETUP_REQUIRED_NOTICE
        wx.showModal({
          title: t('miniapp.auth.mfaSetup.title', '需要先绑定 MFA'),
          content: t('miniapp.auth.mfaSetup.notice', MFA_SETUP_REQUIRED_NOTICE),
          showCancel: false,
          success: () => {
            // 关闭弹窗后留在登录页，用户去 Web / App 账号中心完成首绑后再登录。
          },
        })
      },
    })
    return
  }

  const targetRoute = resolvePostLoginRoute(payload)
  // 登录完成（非 MFA）→ 会话 P-256 登记（auto 选版）：recommended=3 时 ensureRegistered；
  // off/observe 保持 v2；40127 / 非 fresh / required 下登记失败 → 已清会话，留在登录页重登。
  if (targetRoute === HOME_ROUTE) {
    const outcome = await ensureMiniAppSessionKeyAfterLogin()
    if (outcome.status === 'relogin-required') {
      throw new MiniAppHttpError(
        Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
        '会话密钥登记失败，请重新登录。',
        { kind: 'session-key' },
      )
    }
  }
  // 登录换会话：立即重拉权限投影（失败自动回落 registry 默认，不阻塞跳转）。
  void refreshNavigation()
  wx.reLaunch({ url: targetRoute })
}

function startCountdown() {
  stopCountdown()
  countdown.value = OTP_RESEND_SECONDS
  countdownTimer = setInterval(() => {
    countdown.value = tickCountdown(countdown.value)
    if (countdown.value === 0) stopCountdown()
  }, 1000)
}

function selectChannel(type: IOtpType) {
  const next = nextOtpChannel(channel.value, type, capabilities.value)
  if (next === channel.value) return

  channel.value = next
  identifier.value = ''
  verifyCode.value = ''
  otpMessage.value = ''
  otpError.value = ''
}

function handleIdentifierInput(event: WdInputEvent) {
  identifier.value = readWotInputValue(event)
  passwordError.value = ''
}

function handleCodeInput(event: WdInputEvent) {
  verifyCode.value = readWotInputValue(event)
}

function handlePasswordInput(event: WdInputEvent) {
  passwordValue.value = readWotInputValue(event)
  passwordError.value = ''
}

function switchLoginMode(mode: LoginMode) {
  if (loginMode.value === mode) return
  if (mode === 'password' && !showPasswordMode.value) return
  loginMode.value = mode
  otpMessage.value = ''
  otpError.value = ''
  passwordError.value = ''
}

function toggleAgreement() {
  agreed.value = !agreed.value
}

function openAgreement(kind: LoginAgreementKind) {
  const url = LOGIN_AGREEMENT_URLS[kind]
  if (!url) return

  // 打开只认 kind 枚举的 web-view 页（地址取自构建期校验过的 https 配置，不从 query 读取任意 URL）；
  // 页面栈 / 基础库不可达时退化为显式复制链接，保证用户仍能查看协议。
  wx.navigateTo({
    url: `/pages/legal/index?kind=${kind}`,
    fail: () => {
      wx.setClipboardData({
        data: url,
        success: () => {
          wx.showToast({ title: t('miniapp.auth.otp.linkCopied', '链接已复制'), icon: 'none' })
        },
      })
    },
  })
}

function requireAgreement(): boolean {
  if (agreed.value) return true

  const message = t(
    'miniapp.auth.otp.agreementRequired',
    '请先勾选同意《用户协议》与《隐私政策》。',
  )
  if (loginMode.value === 'password') {
    passwordError.value = message
  } else {
    otpError.value = message
  }

  return false
}

async function handleSendCode() {
  if (sending.value || countdown.value > 0) return

  otpMessage.value = ''
  otpError.value = ''

  if (!requireAgreement()) return

  if (!identifierValid.value) {
    otpError.value = t('miniapp.auth.otp.identifierRequired', '请输入正确的手机号或邮箱。')
    return
  }

  if (activeChannel.value?.selectable !== true) {
    otpError.value = channelDisabledNotice.value
    return
  }

  sending.value = true
  try {
    await sendOtpCode({ type: channel.value, identifier: identifier.value })
    otpMessage.value = t('miniapp.auth.otp.sent', '验证码已发送，请查收。')
    startCountdown()
  } catch (error) {
    otpError.value = describeOtpError(toMiniAppOtpError(error), t).message
  } finally {
    sending.value = false
  }
}

async function handleOtpLogin() {
  if (loading.value) return

  otpMessage.value = ''
  otpError.value = ''
  setupRequiredNotice.value = ''

  if (!requireAgreement()) return

  if (!identifierValid.value) {
    otpError.value = t('miniapp.auth.otp.identifierRequired', '请输入正确的手机号或邮箱。')
    return
  }

  if (!codeValid.value) {
    otpError.value = t('miniapp.auth.otp.codeRequired', '请输入验证码。')
    return
  }

  if (activeChannel.value?.selectable !== true) {
    otpError.value = channelDisabledNotice.value
    return
  }

  loading.value = true
  try {
    const session = await loginWithOtp({
      type: channel.value,
      identifier: identifier.value,
      verifyCode: verifyCode.value,
    })
    await finishLogin(session.accessToken)
  } catch (error) {
    otpError.value = describeOtpError(toMiniAppOtpError(error), t).message
  } finally {
    loading.value = false
  }
}

async function handlePasswordLogin() {
  if (passwordLoading.value) return

  passwordError.value = ''
  setupRequiredNotice.value = ''

  if (!requireAgreement()) return

  if (identifier.value.trim().length === 0) {
    passwordError.value = t(
      'miniapp.auth.password.identifierRequired',
      '请输入账号、邮箱或手机号。',
    )
    return
  }

  if (passwordValue.value.trim().length === 0) {
    passwordError.value = t('miniapp.auth.password.required', '请输入密码。')
    return
  }

  passwordLoading.value = true
  try {
    const session = await loginWithOpaque({
      identifier: identifier.value,
      password: passwordValue.value,
    })
    await finishLogin(session.accessToken)
  } catch (error) {
    passwordError.value = describePasswordError(toMiniAppOpaqueError(error), t).message
  } finally {
    passwordLoading.value = false
  }
}

async function handleWechatLogin() {
  if (wechatLoading.value) return

  wechatMessage.value = ''
  setupRequiredNotice.value = ''
  wechatLoading.value = true
  try {
    const outcome = await loginWithWechat()
    if (outcome.status === 'bound') {
      await finishLogin(outcome.session.accessToken)
      return
    }

    // 未绑定 openid 的微信不能再用手机号组件完成绑定（高级生态已下线）。
    wechatMessage.value = t(
      'miniapp.auth.otp.wechatUnbound',
      '该微信尚未绑定账号，请使用手机号或邮箱验证码登录。',
    )
  } catch (error) {
    wechatMessage.value = describeWechatError(toMiniAppWechatError(error), t).message
  } finally {
    wechatLoading.value = false
  }
}
</script>

<template>
  <PageShell :class="themeClass" :title="pageTitle" :subtitle="pageSubtitle" :show-scan="false">
    <view class="login">
      <view
        v-if="loginNotice"
        class="login__session-notice"
        :class="{
          'login__session-notice--error': loginNotice.severity === 'error',
          'login__session-notice--info': loginNotice.severity === 'info',
        }"
        role="alert"
        data-testid="login-notice"
      >
        <view class="login__session-notice-body">
          <text class="login__session-notice-title">{{ loginNoticeTitle }}</text>
          <text class="login__session-notice-message">{{ loginNoticeMessage }}</text>
        </view>
        <text
          class="login__session-notice-dismiss"
          data-testid="login-notice-dismiss"
          @tap="dismissLoginNotice"
        >
          知道了
        </text>
      </view>
      <view class="login__card">
        <text class="login__label">
          {{ loginMode === 'otp' ? otpTitle : passwordTitle }}
        </text>

        <view v-if="showPasswordMode" class="login__mode-tabs">
          <view
            class="login__mode-tab"
            :class="{ 'login__mode-tab--active': loginMode === 'otp' }"
            @tap="switchLoginMode('otp')"
          >
            {{ otpModeLabel }}
          </view>
          <view
            class="login__mode-tab"
            :class="{ 'login__mode-tab--active': loginMode === 'password' }"
            @tap="switchLoginMode('password')"
          >
            {{ passwordModeLabel }}
          </view>
        </view>

        <template v-if="loginMode === 'otp'">
          <view class="login__tabs">
            <view
              v-for="item in channels"
              :key="item.type"
              class="login__tab"
              :class="{
                'login__tab--active': item.type === channel,
                'login__tab--disabled': !item.selectable,
              }"
              @tap="selectChannel(item.type)"
            >
              {{ item.type === 'email' ? emailTabLabel : smsTabLabel }}
            </view>
          </view>

          <template v-if="!channelUnavailable">
            <view class="login__field">
              <text class="login__label">{{ identifierLabel }}</text>
              <wd-input
                :model-value="identifier"
                :placeholder="identifierPlaceholder"
                clearable
                @input="handleIdentifierInput"
              />
            </view>

            <view class="login__field">
              <text class="login__label">{{ codeLabel }}</text>
              <view class="login__code-row">
                <view class="login__code-input">
                  <wd-input
                    :model-value="verifyCode"
                    :placeholder="codePlaceholder"
                    clearable
                    @input="handleCodeInput"
                  />
                </view>
                <view
                  class="login__send"
                  :class="{ 'login__send--disabled': !canSend }"
                  @tap="handleSendCode"
                >
                  {{ sendLabel }}
                </view>
              </view>
            </view>

            <view class="login__actions">
              <wd-button
                type="primary"
                block
                :disabled="loading || !canSubmit"
                @click="handleOtpLogin"
              >
                {{ submitLabel }}
              </wd-button>
            </view>

            <text v-if="activeChannel && !activeChannel.configured" class="login__notice">
              {{ channelNotConfiguredNotice }}
            </text>
            <text v-if="otpMessage" class="login__notice">{{ otpMessage }}</text>
            <text v-if="otpError" class="login__error">{{ otpError }}</text>
          </template>

          <text v-else class="login__notice">{{ channelDisabledNotice }}</text>
        </template>

        <template v-else>
          <view class="login__field">
            <text class="login__label">{{ passwordIdentifierLabel }}</text>
            <wd-input
              :model-value="identifier"
              :placeholder="passwordIdentifierPlaceholder"
              clearable
              @input="handleIdentifierInput"
            />
          </view>

          <view class="login__field">
            <text class="login__label">{{ passwordLabel }}</text>
            <wd-input
              :model-value="passwordValue"
              :placeholder="passwordPlaceholder"
              password
              clearable
              @input="handlePasswordInput"
            />
          </view>

          <view class="login__actions">
            <wd-button
              type="primary"
              block
              :disabled="passwordLoading || !canSubmitPassword"
              @click="handlePasswordLogin"
            >
              {{ passwordSubmitLabel }}
            </wd-button>
          </view>

          <text v-if="passwordError" class="login__error">{{ passwordError }}</text>
        </template>
      </view>

      <view v-if="showWechat" class="login__card login__card--wechat">
        <text class="login__label">{{ wechatSectionTitle }}</text>
        <view class="login__actions login__actions--first">
          <wd-button type="primary" block :disabled="wechatLoading" @click="handleWechatLogin">
            {{ wechatLoginLabel }}
          </wd-button>
        </view>
        <text v-if="wechatMessage" class="login__error">{{ wechatMessage }}</text>
      </view>

      <view class="login__agreement">
        <view class="login__agreement-row" @tap="toggleAgreement">
          <view class="login__checkbox" :class="{ 'login__checkbox--checked': agreed }">
            <text v-if="agreed" class="login__check">✓</text>
          </view>
          <text class="login__agreement-text">{{ agreementText }}</text>
        </view>
        <view v-if="hasAgreementLink" class="login__agreement-links">
          <text
            v-if="LOGIN_AGREEMENT_URLS.userAgreement"
            class="login__link"
            @tap="openAgreement('userAgreement')"
          >
            {{ userAgreementLabel }}
          </text>
          <text
            v-if="LOGIN_AGREEMENT_URLS.privacyPolicy"
            class="login__link"
            @tap="openAgreement('privacyPolicy')"
          >
            {{ privacyPolicyLabel }}
          </text>
        </view>
      </view>

      <text v-if="setupRequiredNotice" class="login__error" data-testid="setup-required-notice">
        {{ setupRequiredNotice }}
      </text>

      <text v-if="capabilitiesState === 'unknown'" class="login__notice">
        {{ capabilitiesUnknownNotice }}
      </text>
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

.login__mode-tabs {
  display: flex;
  gap: 12rpx;
  margin-top: 20rpx;
  margin-bottom: 4rpx;
}

.login__mode-tab {
  flex: 1;
  padding: 18rpx 0;
  border-bottom: 2rpx solid var(--app-border);
  color: var(--app-text-secondary);
  font-size: 28rpx;
  text-align: center;
}

.login__mode-tab--active {
  border-bottom-color: var(--app-primary, #4f6ef7);
  color: var(--app-primary, #4f6ef7);
  font-weight: 600;
}

.login__tabs {
  display: flex;
  gap: 12rpx;
  margin-top: 20rpx;
  margin-bottom: 28rpx;
}

.login__tab {
  flex: 1;
  padding: 16rpx 0;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  color: var(--app-text-secondary);
  font-size: 28rpx;
  text-align: center;
}

.login__tab--active {
  border-color: var(--app-primary, #4f6ef7);
  color: var(--app-primary, #4f6ef7);
  font-weight: 600;
}

.login__tab--disabled {
  opacity: 0.45;
}

.login__code-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.login__code-input {
  flex: 1;
  min-width: 0;
}

.login__send {
  flex: none;
  padding: 18rpx 24rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 12rpx;
  color: var(--app-text);
  font-size: 26rpx;
  white-space: nowrap;
}

.login__send--disabled {
  opacity: 0.45;
}

.login__actions {
  margin-top: 40rpx;
}

.login__actions--first {
  margin-top: 24rpx;
}

.login__agreement {
  padding: 0 8rpx;
}

.login__agreement-row {
  display: flex;
  align-items: flex-start;
  gap: 12rpx;
}

.login__checkbox {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32rpx;
  height: 32rpx;
  margin-top: 4rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 6rpx;
}

.login__checkbox--checked {
  border-color: var(--app-primary, #4f6ef7);
}

.login__check {
  color: var(--app-primary, #4f6ef7);
  font-size: 24rpx;
  line-height: 1;
}

.login__agreement-text {
  color: var(--app-text-secondary);
  font-size: 24rpx;
  line-height: 1.6;
}

.login__agreement-links {
  display: flex;
  gap: 16rpx;
  margin-top: 8rpx;
  padding-left: 44rpx;
}

.login__link {
  color: var(--app-primary, #4f6ef7);
  font-size: 24rpx;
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
  margin-top: 20rpx;
  padding: 20rpx 24rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 16rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.6;
}

.login__session-notice {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20rpx;
  margin-bottom: 24rpx;
  padding: 24rpx 28rpx;
  border: 1rpx solid rgba(245, 158, 11, 0.45);
  border-radius: 18rpx;
  background-color: rgba(245, 158, 11, 0.12);
}

.login__session-notice--error {
  border-color: rgba(239, 68, 68, 0.45);
  background-color: rgba(239, 68, 68, 0.12);
}

.login__session-notice--info {
  border-color: rgba(14, 165, 233, 0.4);
  background-color: rgba(14, 165, 233, 0.1);
}

.login__session-notice-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8rpx;
}

.login__session-notice-title {
  color: var(--app-text);
  font-size: 28rpx;
  font-weight: 700;
}

.login__session-notice-message {
  color: var(--app-text-secondary);
  font-size: 25rpx;
  line-height: 1.6;
}

.login__session-notice-dismiss {
  flex-shrink: 0;
  color: var(--app-primary, #4f6ef7);
  font-size: 24rpx;
  line-height: 1.6;
}
</style>
