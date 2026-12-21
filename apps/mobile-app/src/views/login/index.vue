<script setup lang="ts">
import type { IOtpType } from '@walnut/contract'
import type { ErrorSeverity, SessionEndNotice } from '@walnut/error-presentation'
import type { LoginMethod, LoginStep, MfaStatusPhase, MfaStatusTransition } from './login-flow'
import type { MobileAuthCapabilities } from '@/api/capabilities'
import type { MobileOtpError } from '@/api/otp'
import type { SecureStorageMode, SecureStorageStatus } from '@/session/secure-storage'
import type { StoredAuthSession } from '@/session/session'
import { OtpType } from '@walnut/contract'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  authCapabilitiesApi,
  deviceApi,
  http,
  mfaApi,
  opaqueApi,
  otpApi,
  sessionApi,
  sessionStore,
} from '@/api'
import { hasTotpChannel } from '@/api/mfa'
import { isLoginIdentifierValid, OTP_RESEND_SECONDS, toMobileOtpError } from '@/api/otp'
import { appLock } from '@/app-lock'
import { resolveMobileErrorPresentation } from '@/http/business/error-presentation'
import { clearMobileDeviceLoginNotice, consumeMobileDeviceLoginNotice } from '@/http/business/flows'
import {
  clearMobileSessionEndNotice,
  consumeMobileSessionEndNotice,
  subscribeMobileSessionEndNotice,
} from '@/http/business/session-end-notice'
import {
  getSessionStorageMode,
  getSessionStorageStatus,
  sessionStorageReady,
  subscribeSessionStorageStatus,
} from '@/http/http'
import { decodeAccessTokenPayload } from '@/session/jwt'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import {
  canSelectLoginMethod,
  canSubmitPasswordLogin,
  createMfaStatusCheckingState,
  describeOpaqueLoginError,
  MFA_SETUP_REQUIRED_MESSAGE,
  resolveLoginMethodAvailability,
  resolveMfaStatusTransition,
  resolveMfaVerifyTransition,
  resolvePostLoginMfaDecision,
} from './login-flow'

/**
 * 登录页：OTP（短信 / 邮箱）+ 统一 OPAQUE 密码登录（能力驱动显隐）；登录后按 AT realm 分流 MFA。
 * 密码 tab 由 `/auth/capabilities` 的 `opaque.enabled` 控制，探测失败 fail-closed 隐藏；
 * CAP 仍由 fetch-client 统一求解并在 40111/40116/40117 重放。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.3 M1
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.1/§4.2
 */

const router = useRouter()
const route = useRoute()

const method = ref<LoginMethod>('otp')
const authCapabilities = ref<MobileAuthCapabilities | null>(null)
const channel = ref<IOtpType>(OtpType.SMS)
const identifier = ref('')
const verifyCode = ref('')
const password = ref('')
const mfaCode = ref('')

const step = ref<LoginStep>('login')
// F3：`verify` 分流下 `mfa/status` 未确认前不展示验证码/不进首页；失败时停在可重试的错误态
const mfaStatusPhase = ref<MfaStatusPhase>('checking')
const sending = ref(false)
const submitting = ref(false)
const error = ref('')
const info = ref('')
const countdown = ref(0)
const deviceReady = ref(false)
const storageStatus = ref<SecureStorageStatus | 'pending'>('pending')
const storageMode = ref<SecureStorageMode>('memory')
/** 指纹失效 / lockout 走「其他方式登录」时由 app-lock controller 写入的一次性说明。 */
const lockNotice = computed(() => appLock.state.notice)
/**
 * 登录页一次性原因（内存态，不写 URL / 不落盘）：
 *   - `sessionEndNotice`：request 判定终态后 `describeSessionEndNotice(meta, code)` 记录
 *     （40102 + revokeReason / 40109 / 40121 / 40123 / 40124 / 40127）；
 *   - `deviceLoginNotice`：设备页「退出登录」回登录页时记录（device-blocked / device-locked）。
 * 两者互斥展示（设备原因优先）；`onMounted` 消费一次，登录成功 / 关闭即清。
 */
const sessionEndNotice = ref<SessionEndNotice | null>(null)
const deviceLoginNotice = ref<'blocked' | 'locked' | null>(null)
let unsubscribeSessionEndNotice: (() => void) | null = null

interface LoginPageNotice {
  readonly source: 'session-end' | 'device-blocked' | 'device-locked'
  readonly title: string
  readonly message: string
  readonly severity: ErrorSeverity
}

const loginNotice = computed<LoginPageNotice | null>(() => {
  if (deviceLoginNotice.value !== null) {
    const kind = deviceLoginNotice.value
    const resolution = resolveMobileErrorPresentation(kind === 'blocked' ? 40607 : 40606)
    const copy = resolution.copy
    const defaults =
      kind === 'blocked'
        ? { title: '设备已被禁用', message: '此设备已被管理员停用，暂时无法访问或登录。' }
        : { title: '设备已被锁定', message: '此设备已被管理员锁定，解锁后可重新检测并继续使用。' }
    return {
      source: kind === 'blocked' ? 'device-blocked' : 'device-locked',
      title: copy.fallbackTitle ?? defaults.title,
      message: copy.fallbackMessage ?? defaults.message,
      severity: resolution.severity,
    }
  }
  const notice = sessionEndNotice.value
  if (notice === null) return null
  return {
    source: 'session-end',
    title: notice.fallbackTitle,
    message: notice.fallback,
    severity: notice.severity,
  }
})

function dismissLoginNotice(): void {
  sessionEndNotice.value = null
  deviceLoginNotice.value = null
  clearMobileSessionEndNotice()
  clearMobileDeviceLoginNotice()
}

let countdownTimer: ReturnType<typeof setInterval> | null = null
let unsubscribeStorage: (() => void) | null = null

const isSms = computed(() => channel.value === OtpType.SMS)
const passwordEnabled = computed(
  () => resolveLoginMethodAvailability(authCapabilities.value).password,
)
const canSubmit = computed(
  () =>
    deviceReady.value &&
    !submitting.value &&
    identifier.value.trim() !== '' &&
    verifyCode.value.trim() !== '',
)
const canSubmitPassword = computed(() =>
  canSubmitPasswordLogin({
    deviceReady: deviceReady.value,
    submitting: submitting.value,
    identifier: identifier.value,
    password: password.value,
  }),
)

function clearTimer(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

function startCountdown(): void {
  countdown.value = OTP_RESEND_SECONDS
  clearTimer()
  countdownTimer = setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) {
      countdown.value = 0
      clearTimer()
    }
  }, 1000)
}

function describeOtpError(reason: unknown): string {
  const otpError = toMobileOtpError(reason)
  const messages: Record<MobileOtpError['code'], string> = {
    INVALID_IDENTIFIER: '请输入有效的手机号或邮箱',
    INVALID_VERIFY_CODE: '验证码错误或已过期',
    REALM_CONFLICT: '该账号无法通过当前方式登录，请联系管理员或稍后再试',
    RATE_LIMITED: '请求过于频繁，请稍后再试',
    CHANNEL_DISABLED: '该登录方式已关闭',
    CHANNEL_UNAVAILABLE: '登录服务暂不可用，请稍后再试',
    SIGNUP_BANNED: '当前未开放新用户注册',
    ACCOUNT_BANNED: '账号已被禁用',
    DUPLICATE_SIGN_IN: '该设备已有会话，请稍后重试',
    SESSION_ENDED: '会话已结束，请重新登录',
    CLIENT_MISMATCH: '登录会话不匹配，请重新登录',
    UNKNOWN: otpError.message || '登录失败，请稍后再试',
  }
  return messages[otpError.code]
}

function selectChannel(next: IOtpType): void {
  if (next === channel.value) return
  channel.value = next
  verifyCode.value = ''
  error.value = ''
}

function selectOtpChannel(next: IOtpType): void {
  const methodChanged = method.value !== 'otp'
  method.value = 'otp'

  if (methodChanged) {
    error.value = ''
    info.value = ''
    verifyCode.value = ''
  }

  selectChannel(next)
}

function selectMethod(next: LoginMethod): void {
  if (next === method.value) return
  if (!canSelectLoginMethod(next, authCapabilities.value)) return

  method.value = next
  error.value = ''
  info.value = ''
  verifyCode.value = ''
}

watch(passwordEnabled, (enabled) => {
  if (!enabled && method.value === 'password') {
    method.value = 'otp'
    error.value = ''
    info.value = ''
  }
})

onMounted(async () => {
  // 一次性原因（内存态）：先订阅再消费，避免清态导航与记录时序竞争丢 banner。
  unsubscribeSessionEndNotice = subscribeMobileSessionEndNotice((notice) => {
    sessionEndNotice.value = notice
    // 已在页面展示 → 清 pending（只展示一次，不写 URL / 不落盘）。
    clearMobileSessionEndNotice()
  })
  const deviceNotice = consumeMobileDeviceLoginNotice()
  if (deviceNotice !== null) deviceLoginNotice.value = deviceNotice
  const pendingNotice = consumeMobileSessionEndNotice()
  if (pendingNotice !== null) sessionEndNotice.value = pendingNotice

  await sessionStorageReady
  // 先订阅再读快照：避免两次读取之间漏掉状态变化。
  unsubscribeStorage = subscribeSessionStorageStatus(() => {
    storageStatus.value = getSessionStorageStatus()
    storageMode.value = getSessionStorageMode()
  })
  storageStatus.value = getSessionStorageStatus()
  storageMode.value = getSessionStorageMode()

  void authCapabilitiesApi
    .load()
    .then((value) => {
      authCapabilities.value = value
    })
    .catch(() => {
      authCapabilities.value = null
    })

  try {
    await deviceApi.ensureRegistered()
    deviceReady.value = true
  } catch (reason) {
    error.value = `设备登记失败：${reason instanceof Error ? reason.message : String(reason)}`
  }

  // 冷启动恢复（F3）：路由守卫把「AT 仍要求 MFA 验证」的会话送回登录页；这里恢复 MFA 步骤并
  // 重新探测 `mfa/status`，而不是展示登录表单或让首页误称「已登录」。
  const existing = sessionStore.getSession()
  if (
    existing !== null &&
    (route.query.step === 'mfa' ||
      (resolvePostLoginMfaDecision(decodeAccessTokenPayload(existing.accessToken)) === 'verify' &&
        !mfaStepUpTracker.isVerified(existing)))
  ) {
    await beginMfaVerification()
  }
})

onUnmounted(() => {
  unsubscribeSessionEndNotice?.()
  unsubscribeSessionEndNotice = null
  clearTimer()
  unsubscribeStorage?.()
})

async function sendCode(): Promise<void> {
  error.value = ''
  info.value = ''

  if (!isLoginIdentifierValid(channel.value, identifier.value)) {
    error.value = isSms.value ? '请输入有效的手机号' : '请输入有效的邮箱地址'
    return
  }

  sending.value = true
  try {
    await otpApi.send({ type: channel.value, identifier: identifier.value })
    info.value = '验证码已发送，请查收'
    startCountdown()
  } catch (reason) {
    error.value = describeOtpError(reason)
  } finally {
    sending.value = false
  }
}

function applyMfaStatusTransition(transition: MfaStatusTransition): void {
  mfaStatusPhase.value = transition.phase
  error.value = transition.error
  info.value = transition.info
}

/**
 * 重新探测 MFA 通道（F3）：`mfa/status` 失败时**不**回退首页——AT 的 `verify` 声明说明第二因子
 * 尚未完成，首页「已登录」是误导且受保护请求会被服务端 40114/40115 拦；停在 MFA 错误态可重试。
 */
async function loadMfaStatus(): Promise<void> {
  applyMfaStatusTransition(createMfaStatusCheckingState())
  try {
    const status = await mfaApi.getStatus()
    applyMfaStatusTransition(
      resolveMfaStatusTransition({ ok: true, hasTotp: hasTotpChannel(status) }),
    )
  } catch (reason) {
    applyMfaStatusTransition(resolveMfaStatusTransition({ ok: false, error: reason }))
  }
}

async function beginMfaVerification(): Promise<void> {
  step.value = 'mfa'
  mfaCode.value = ''
  await loadMfaStatus()
}

async function retryMfaStatus(): Promise<void> {
  if (mfaStatusPhase.value === 'checking') return
  await loadMfaStatus()
}

/** MFA 错误态的退出口：尽力撤服务端 RT 并清本地态，回到登录表单（避免用户被卡死）。 */
async function signOutToLoginForm(): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  error.value = ''
  info.value = ''
  try {
    await sessionApi.signout()
  } catch {
    // 服务端撤 RT 失败不阻塞本地登出：本地会话必须清掉，否则路由守卫会继续把 /login 送回 MFA 态
    sessionStore.clearAuthSession()
    await sessionStore.flush()
  } finally {
    submitting.value = false
    // 本地 step-up 标记也必须清掉：否则同 sid 的会话若再次出现会被守卫当作已测
    mfaStepUpTracker.clear()
    step.value = 'login'
    mfaCode.value = ''
    mfaStatusPhase.value = 'checking'
    error.value = ''
    info.value = ''
  }
}

/**
 * Sign v3：登录 / MFA 完成后的会话 P-256 登记（`ensureRegistered(sid)`，fresh-login 由服务端判定）。
 * 成功 → 后续已登录请求走 v3；40129(auto) → 静默继续 v2；其余失败 → 组合根已清会话，停在登录
 * 表单提示重新登录（「失败 / 非 fresh 重登」）。绝不把「登记失败」当成已登录放行。
 */
async function ensureSessionKeyForLogin(): Promise<boolean> {
  try {
    await http.ensureSessionKeyAfterLogin()
    return true
  } catch {
    step.value = 'login'
    mfaCode.value = ''
    mfaStatusPhase.value = 'checking'
    info.value = ''
    error.value = '会话安全初始化失败，请重新登录后再试。'
    return false
  }
}

async function completeLogin(session: StoredAuthSession): Promise<void> {
  // 新的登录会话（新 sid）：先清旧会话的 step-up 标记，避免换会话后沿用旧标记
  mfaStepUpTracker.clear()
  // 不按 realm 硬编码：服务端登录签发时把 `mfaSetupRequired`（策略要求）写入 AT，
  // 客户端按 payload 的 mfaSetup / mfaVerified / mfaSetupRequired 分流。
  const payload = decodeAccessTokenPayload(session.accessToken)
  const decision = resolvePostLoginMfaDecision(payload)

  if (decision === 'setup-required') {
    // 移动端没有 MFA 首绑 UI：撤销刚建立的会话并留在登录页提示去 Web 账号中心绑定，
    // 避免用户带着一个「所有业务端点都会 40114」的会话进入首页。
    try {
      await sessionApi.signout()
    } catch {
      // 服务端撤 RT 失败不阻塞本地登出（sessionApi 内部已尝试清本地态）
    }
    error.value = MFA_SETUP_REQUIRED_MESSAGE
    return
  }

  if (decision === 'verify') {
    // 进入 MFA 步骤并确认通道；失败留在 MFA 错误态（可重试），只有验证码校验成功才进首页。
    await beginMfaVerification()
    return
  }

  // 登录完成（无 MFA）：先登记会话 P-256 key，成功后才允许进首页。
  if (!(await ensureSessionKeyForLogin())) return
  dismissLoginNotice()
  await router.replace({ name: 'home' })
}

async function submitLogin(): Promise<void> {
  error.value = ''
  info.value = ''

  if (!canSubmit.value) {
    error.value = '请填写完整的登录信息'
    return
  }

  submitting.value = true
  try {
    const session = await otpApi.login({
      type: channel.value,
      identifier: identifier.value,
      verifyCode: verifyCode.value,
    })
    await completeLogin(session)
  } catch (reason) {
    error.value = describeOtpError(reason)
  } finally {
    submitting.value = false
  }
}

async function submitPasswordLogin(): Promise<void> {
  error.value = ''
  info.value = ''

  if (!canSubmitPassword.value) {
    error.value = '请填写完整的登录信息'
    return
  }

  submitting.value = true
  try {
    const session = await opaqueApi.login({
      identifier: identifier.value,
      password: password.value,
    })
    await completeLogin(session)
  } catch (reason) {
    error.value = describeOpaqueLoginError(reason)
  } finally {
    submitting.value = false
  }
}

async function submitMfa(): Promise<void> {
  error.value = ''
  info.value = ''

  if (!/^\d{6}$|^[a-z0-9-]{8,20}$/i.test(mfaCode.value.trim())) {
    error.value = '请输入 6 位动态码或备用码'
    return
  }

  submitting.value = true
  try {
    const verifiedSession = await mfaApi.verifyTotp(mfaCode.value)
    // F3-R：AT 的 mfaVerified 是设备信任语义（trusted=false 时仍为 false），必须用本地 step-up
    // 标记告诉守卫「本次会话已完成第二因子」，否则 router.replace('home') 会被弹回登录页。
    if (!mfaStepUpTracker.markVerified(verifiedSession)) {
      error.value = '两步验证已通过，但无法记录当前会话的验证状态，请重试或退出后重新登录。'
      info.value = ''
      return
    }
    // MFA 完成 = 登录完成：登记会话 P-256 key（fresh-login 窗口从首次登录起算）；失败回登录表单。
    if (!(await ensureSessionKeyForLogin())) return
    const transition = resolveMfaVerifyTransition({ ok: true })
    error.value = transition.error
    info.value = transition.info
    if (transition.clearCode) mfaCode.value = ''
    dismissLoginNotice()
    await router.replace({ name: 'home' })
  } catch (reason) {
    const transition = resolveMfaVerifyTransition({
      ok: false,
      error: reason,
      sessionPresent: sessionStore.getSession() !== null,
    })
    step.value = transition.step
    error.value = transition.error
    info.value = transition.info
    if (transition.clearCode) mfaCode.value = ''
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <main class="login" data-testid="login-screen">
    <header class="hero">
      <p class="eyebrow">Walnut</p>
      <h1 class="title">登录</h1>
      <p class="subtitle">
        使用手机号或邮箱验证码登录，也可切换账号密码登录；管理员账号登录后按需完成两步验证。
      </p>
    </header>

    <section
      v-if="loginNotice"
      class="session-notice"
      :class="{
        'session-notice--error': loginNotice.severity === 'error',
        'session-notice--info': loginNotice.severity === 'info',
      }"
      role="alert"
      data-testid="login-notice"
    >
      <div class="session-notice__body">
        <strong class="session-notice__title">{{ loginNotice.title }}</strong>
        <span class="session-notice__message">{{ loginNotice.message }}</span>
      </div>
      <button
        type="button"
        class="session-notice__dismiss"
        data-testid="login-notice-dismiss"
        @click="dismissLoginNotice"
      >
        知道了
      </button>
    </section>

    <p v-if="lockNotice" class="warning lock-notice" role="status" data-testid="app-lock-notice">
      <span>{{ lockNotice }}</span>
      <button type="button" class="notice-dismiss" @click="appLock.dismissNotice()">知道了</button>
    </p>

    <p
      v-if="storageStatus === 'unavailable'"
      class="warning"
      role="status"
      data-testid="storage-unavailable"
    >
      安全存储不可用：本次登录仅在当前进程有效，重启后需重新登录（不会落明文）。
    </p>
    <p
      v-else-if="storageStatus === 'degraded'"
      class="warning"
      role="status"
      data-testid="storage-degraded"
    >
      {{
        storageMode === 'dev-plaintext'
          ? '安全存储降级：开发态使用 localStorage 明文（仅 DEV + 非原生）。'
          : '安全存储降级：会话可能未保存，必要时请重新登录（不会回退明文）。'
      }}
    </p>

    <section v-if="step === 'login'" class="card">
      <div class="tabs" role="tablist" aria-label="登录方式">
        <button
          type="button"
          role="tab"
          class="tab"
          :aria-selected="method === 'otp' && isSms"
          :class="{ active: method === 'otp' && isSms }"
          @click="selectOtpChannel(OtpType.SMS)"
        >
          手机验证码
        </button>
        <button
          type="button"
          role="tab"
          class="tab"
          :aria-selected="method === 'otp' && !isSms"
          :class="{ active: method === 'otp' && !isSms }"
          @click="selectOtpChannel(OtpType.EMAIL)"
        >
          邮箱验证码
        </button>
        <button
          v-if="passwordEnabled"
          type="button"
          role="tab"
          class="tab"
          :aria-selected="method === 'password'"
          :class="{ active: method === 'password' }"
          data-testid="login-password-tab"
          @click="selectMethod('password')"
        >
          密码
        </button>
      </div>

      <template v-if="method === 'otp'">
        <label class="field">
          <span>{{ isSms ? '手机号' : '邮箱' }}</span>
          <input
            v-model="identifier"
            :type="isSms ? 'tel' : 'email'"
            :placeholder="isSms ? '13800138000' : 'name@example.com'"
            autocomplete="username"
            :disabled="submitting"
          />
        </label>

        <label class="field">
          <span>验证码</span>
          <div class="code-row">
            <input
              v-model="verifyCode"
              type="text"
              inputmode="numeric"
              placeholder="6 位验证码"
              autocomplete="one-time-code"
              :disabled="submitting"
            />
            <button
              type="button"
              class="secondary"
              :disabled="sending || countdown > 0 || !deviceReady"
              @click="sendCode"
            >
              {{ countdown > 0 ? `${countdown}s` : sending ? '发送中…' : '获取验证码' }}
            </button>
          </div>
        </label>

        <button
          type="button"
          class="primary"
          :disabled="!canSubmit"
          data-testid="login-submit"
          @click="submitLogin"
        >
          {{ submitting ? '登录中…' : '登录' }}
        </button>
      </template>

      <template v-else>
        <label class="field">
          <span>用户名 / 邮箱 / 手机号</span>
          <input
            v-model="identifier"
            type="text"
            placeholder="用户名 / 邮箱 / 手机号"
            autocomplete="username"
            :disabled="submitting"
            data-testid="password-identifier"
          />
        </label>

        <label class="field">
          <span>密码</span>
          <input
            v-model="password"
            type="password"
            placeholder="请输入密码"
            autocomplete="current-password"
            :disabled="submitting"
            data-testid="password-input"
          />
        </label>

        <button
          type="button"
          class="primary"
          :disabled="!canSubmitPassword"
          data-testid="password-login-submit"
          @click="submitPasswordLogin"
        >
          {{ submitting ? '登录中…' : '登录' }}
        </button>
      </template>
    </section>

    <section v-else class="card" data-testid="mfa-step">
      <h2 class="section-title">两步验证</h2>

      <template v-if="mfaStatusPhase === 'ready'">
        <p class="hint">账号已开启 TOTP。请输入身份验证器中的 6 位动态码或一枚备用码。</p>

        <label class="field">
          <span>动态码 / 备用码</span>
          <input
            v-model="mfaCode"
            type="text"
            inputmode="numeric"
            placeholder="000000"
            autocomplete="one-time-code"
            :disabled="submitting"
            data-testid="mfa-code"
          />
        </label>

        <button
          type="button"
          class="primary"
          :disabled="submitting || mfaCode.trim() === ''"
          data-testid="mfa-submit"
          @click="submitMfa"
        >
          {{ submitting ? '验证中…' : '完成验证' }}
        </button>
      </template>

      <template v-else-if="mfaStatusPhase === 'checking'">
        <p class="hint" role="status" data-testid="mfa-status-loading">正在确认两步验证方式…</p>
      </template>

      <template v-else>
        <!-- F3：mfa/status 失败/无 TOTP 通道时停在错误态，不回退首页；重试会重新探测 -->
        <p class="hint">已停止进入首页：当前会话尚未完成两步验证。</p>
        <button
          type="button"
          class="primary"
          :disabled="submitting"
          data-testid="mfa-status-retry"
          @click="retryMfaStatus"
        >
          重试
        </button>
        <button
          type="button"
          class="secondary"
          :disabled="submitting"
          data-testid="mfa-signout"
          @click="signOutToLoginForm"
        >
          退出并重新登录
        </button>
      </template>
    </section>

    <p v-if="error" class="error" role="alert" data-testid="login-error">{{ error }}</p>
    <p v-if="info" class="info" data-testid="login-info">{{ info }}</p>

    <footer class="foot">
      <span>{{ deviceReady ? '设备已登记' : '正在登记设备…' }}</span>
      <span>{{ passwordEnabled ? '支持验证码 / 密码登录' : '支持验证码登录' }}</span>
    </footer>
  </main>
</template>

<style scoped>
.login {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 440px;
  min-height: 100vh;
  margin: 0 auto;
  padding: 48px 20px calc(24px + env(safe-area-inset-bottom));
}

.hero {
  text-align: center;
}

.eyebrow {
  margin: 0;
  font-size: 12px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: #64748b;
}

.title {
  margin: 8px 0;
  font-size: 30px;
  font-weight: 700;
}

.subtitle {
  margin: 0;
  font-size: 12px;
  color: #94a3b8;
  word-break: break-all;
}

.subtitle code {
  color: #cbd5e1;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  border: 1px solid #334155;
  border-radius: 16px;
  background: #1e293b;
}

.tabs {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 6px;
  padding: 4px;
  border-radius: 10px;
  background: #0f172a;
}

.tab {
  padding: 8px 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #94a3b8;
  font-size: 13px;
  cursor: pointer;
}

.tab.active {
  background: #334155;
  color: #f8fafc;
}

.tab:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: #cbd5e1;
}

.field input {
  width: 100%;
  padding: 11px 12px;
  border: 1px solid #334155;
  border-radius: 10px;
  background: #0f172a;
  color: #f8fafc;
  font-size: 15px;
  outline: none;
}

.field input:focus {
  border-color: #38bdf8;
}

.code-row {
  display: flex;
  gap: 8px;
}

.code-row input {
  flex: 1;
}

.primary,
.secondary {
  border: 0;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.primary {
  padding: 12px;
  background: #0ea5e9;
  color: #06202f;
}

.secondary {
  flex: none;
  padding: 0 12px;
  background: #334155;
  color: #e2e8f0;
}

.primary:disabled,
.secondary:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.section-title {
  margin: 0;
  font-size: 18px;
}

.hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: #94a3b8;
}

.error,
.info {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.5;
}

.error {
  background: #431418;
  color: #fca5a5;
}

.info {
  background: #0c2a38;
  color: #7dd3fc;
}

.warning {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid #78350f;
  border-radius: 10px;
  background: #2f1a08;
  color: #fcd34d;
  font-size: 12px;
  line-height: 1.5;
}

.lock-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.notice-dismiss {
  flex: none;
  padding: 4px 8px;
  border: 1px solid #78350f;
  border-radius: 7px;
  background: transparent;
  color: #fcd34d;
  font-size: 11px;
  cursor: pointer;
}

.session-notice {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid #78350f;
  border-radius: 10px;
  background: #2f1a08;
  color: #fcd34d;
  font-size: 12px;
  line-height: 1.5;
}

.session-notice--error {
  border-color: #7f1d1d;
  background: #3b1116;
  color: #fca5a5;
}

.session-notice--info {
  border-color: #0c4a6e;
  background: #0c2a38;
  color: #7dd3fc;
}

.session-notice__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.session-notice__title {
  color: #f8fafc;
  font-size: 13px;
  font-weight: 700;
}

.session-notice__message {
  word-break: break-word;
}

.session-notice__dismiss {
  flex: none;
  padding: 4px 8px;
  border: 1px solid currentcolor;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font-size: 11px;
  cursor: pointer;
}

.foot {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-top: auto;
  font-size: 12px;
  color: #64748b;
}
</style>
