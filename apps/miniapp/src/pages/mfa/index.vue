<script setup lang="ts">
import type { MfaMethod } from './mfa-flow'
import type { WdInputEvent, WdSwitchEvent } from '@/types/wot-events'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { definePageJson } from 'weapp-vite/json'
import { computed, onLoad, onShow, onUnload, ref } from 'wevu'
import { applyAuthTokenPayload, resolveUserNameFromAccessToken } from '@/api/app-session'
import { clearAuthSession, clearPersistedAuthCredentials, getAuthSession } from '@/api/auth-token'
import { mfaApi } from '@/api/mfa'
import { ensureMiniAppSessionKeyAfterLogin } from '@/api/session-key'
import PageShell from '@/components/PageShell/index.vue'
import { MiniAppHttpError } from '@/http/http-client'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { refreshNavigation } from '@/navigation/navigation'
import { guardProtectedPageOnShow, reLaunchToLogin } from '@/pages/login/guard'
import { HOME_ROUTE, resolveMfaRedirect } from '@/pages/login/post-login'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { readWotInputValue, readWotSwitchValue } from '@/utils/wot-event'
import { createMfaController } from './mfa-controller'

/**
 * MFA 第二因子页（TOTP 6 位码 / 备用码）。
 *
 * 登录页在 OTP / 密码 / 微信登录成功后按 AT payload 的 `mfaSetup && !mfaVerified`
 * 跳到这里；成功后用轮换后的 AT / RT 覆盖本地会话并回到原页面（默认首页）。
 *
 * K7c 起服务端 `RequireClientType` 已包含 miniapp / mobile-app：管理员在 miniapp
 * 用 OTP 登录后走同一条 TOTP 第二因子通道；若端被策略关闭，40122 映射为明确错误，
 * 不伪装成功。
 */

definePageJson({
  navigationBarTitleText: '二次验证',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
usePageTitle('miniapp.mfa.title', '二次验证')

const redirect = ref(HOME_ROUTE)
const inputValue = ref('')

const controller = createMfaController({
  getStatus: () => mfaApi.getStatus(),
  verify: (input) => mfaApi.verifyTotp(input.code, input.trusted),
  applySession: async (rotation) => {
    // 注意：新 AT 的 mfaVerified 反映「设备信任」（trusted 勾选），不是本次会话是否
    // 通过校验；服务端成功响应 + 已验证缓存才是权威。这里只校验 payload 可解析。
    const current = getAuthSession()
    // MFA 轮换会写回 AT/RT（加密存储）：必须 await 并检查 vault 就绪，不能 fire-and-forget。
    const vaultReady = await prepareStorageVault()
    if (!vaultReady) {
      // 无法加密写入旋转后的凭据：清掉旧持久化值，避免重启复活旧会话。
      clearPersistedAuthCredentials()
    }
    await applyAuthTokenPayload(
      rotation,
      resolveUserNameFromAccessToken(rotation.accessToken ?? '') || current?.userName || '',
      current?.sessionKey || '',
      // MFA 轮换在服务端换锁旧 RT：响应必须回新 RT，缺 RT 时 fail-closed（与 mobile 对齐）。
      { requireRefreshToken: true },
    )
    // MFA 通过 = 登录完成：会话 P-256 登记（fresh-login 窗口内；auto 选版）。失败按
    // relogin-required（40127 / 非 fresh / required 下失败）已清会话 → 回登录页重登。
    const outcome = await ensureMiniAppSessionKeyAfterLogin()
    if (outcome.status === 'relogin-required') {
      throw new MiniAppHttpError(
        Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
        '会话密钥登记失败，请重新登录。',
        { kind: 'session-key' },
      )
    }
    // MFA 通过后授权输入可能变化（管理员 MFA 已验证 / 角色权限），重拉导航投影。
    void refreshNavigation()
  },
  onVerified: () => {
    setTimeout(goBackAfterVerify, 600)
  },
})

const {
  statusState,
  phase,
  available,
  method,
  trusted,
  canTrustDevice,
  error,
  errorCode,
  sessionEnded,
  canSubmit,
  load,
  setMethod,
  setCode,
  setTrusted,
  submit,
  dispose,
} = controller

const pageTitle = computed(() => t('miniapp.mfa.title', '二次验证'))
const pageSubtitle = computed(() => t('miniapp.mfa.subtitle', '当前账号需要完成第二因子验证'))
const totpLabel = computed(() => t('miniapp.mfa.totp', '动态验证码'))
const backupLabel = computed(() => t('miniapp.mfa.backup', '备用码'))
const totpHint = computed(() => t('miniapp.mfa.totpHint', '打开身份验证器，输入当前 6 位动态码。'))
const backupHint = computed(() =>
  t('miniapp.mfa.backupHint', '输入绑定 MFA 时生成的备用码（12 位，可带分隔符）。'),
)
const trustedLabel = computed(() => t('miniapp.mfa.trusted.label', '信任此设备（默认 30 天）'))
const trustedHint = computed(() =>
  t(
    'miniapp.mfa.trusted.hint',
    '开启后当前设备在信任期内（默认 30 天，以服务端策略为准）无需再次输入动态码；仅动态验证码验证可开启，请勿在公共设备开启。',
  ),
)
const backupTrustedHint = computed(() =>
  t('miniapp.mfa.trusted.backupUnsupported', '备用码验证不支持信任此设备。'),
)
const loadingLabel = computed(() => t('miniapp.mfa.loading', '正在获取 MFA 状态…'))
const verifyLabel = computed(() =>
  phase.value === 'verifying' ? t('comp.base.loading', '验证中…') : t('miniapp.mfa.verify', '验证'),
)
const retryLabel = computed(() => t('miniapp.mfa.retry', '重试'))
const reloginLabel = computed(() => t('app.user.relogin', '重新登录'))
const homeLabel = computed(() => t('miniapp.mfa.backHome', '返回首页'))
const unavailableLabel = computed(() =>
  t(
    'miniapp.mfa.unavailable',
    '当前账号未绑定可用的 TOTP，请先在账号中心（Web / App）完成 MFA 绑定。',
  ),
)
const verifiedLabel = computed(() => t('miniapp.mfa.verified', '验证成功，正在返回…'))
const sessionEndedHint = computed(() =>
  t('miniapp.mfa.sessionEnded', '当前会话已结束，请重新登录后再验证。'),
)
const mfaRequiredHint = computed(() =>
  t('miniapp.mfa.required', '请完成二次验证后继续使用管理端能力。'),
)

onLoad((query: Record<string, string | undefined>) => {
  redirect.value = resolveMfaRedirect(query?.redirect)
  void load()
})

onShow(() => {
  guardProtectedPageOnShow()
})

onUnload(dispose)

function handleInput(event: WdInputEvent) {
  inputValue.value = readWotInputValue(event)
  setCode(inputValue.value)
}

function selectMethod(next: MfaMethod) {
  if (method.value === next) return
  setMethod(next)
  inputValue.value = ''
}

function handleTrustChange(event: WdSwitchEvent) {
  setTrusted(readWotSwitchValue(event) === true)
}

function handleSubmit() {
  void submit()
}

function goBackAfterVerify() {
  wx.reLaunch({ url: redirect.value })
}

function goLogin() {
  clearAuthSession()
  reLaunchToLogin()
}

function goHome() {
  wx.reLaunch({ url: redirect.value })
}

/** 状态接口失败时按错误码给出可操作出口（不把 40122 当成已通过）。 */
const canRetry = computed(() => statusState.value === 'failed' && !sessionEnded.value)
</script>

<template>
  <PageShell :class="themeClass" :title="pageTitle" :subtitle="pageSubtitle" :show-scan="false">
    <view class="mfa">
      <view v-if="statusState === 'loading'" class="mfa__card">
        <text class="mfa__hint">{{ loadingLabel }}</text>
      </view>

      <view v-else-if="statusState === 'failed'" class="mfa__card">
        <text class="mfa__error">{{ error }}</text>
        <text v-if="sessionEnded" class="mfa__hint">{{ sessionEndedHint }}</text>
        <view class="mfa__actions">
          <wd-button v-if="canRetry" type="primary" block @click="load">
            {{ retryLabel }}
          </wd-button>
          <wd-button v-if="sessionEnded" type="primary" block @click="goLogin">
            {{ reloginLabel }}
          </wd-button>
          <wd-button block @click="goHome">{{ homeLabel }}</wd-button>
        </view>
      </view>

      <view v-else-if="!available" class="mfa__card">
        <text class="mfa__hint">{{ unavailableLabel }}</text>
        <view class="mfa__actions">
          <wd-button type="primary" block @click="goHome">{{ homeLabel }}</wd-button>
        </view>
      </view>

      <view v-else-if="phase === 'verified'" class="mfa__card">
        <text class="mfa__success">{{ verifiedLabel }}</text>
      </view>

      <view v-else class="mfa__card">
        <text class="mfa__label">{{ pageTitle }}</text>

        <view class="mfa__tabs">
          <view
            class="mfa__tab"
            :class="method === 'totp' ? 'mfa__tab--active' : ''"
            @tap="selectMethod('totp')"
          >
            {{ totpLabel }}
          </view>
          <view
            class="mfa__tab"
            :class="method === 'backup' ? 'mfa__tab--active' : ''"
            @tap="selectMethod('backup')"
          >
            {{ backupLabel }}
          </view>
        </view>

        <text class="mfa__label">{{ method === 'totp' ? totpLabel : backupLabel }}</text>
        <wd-input
          :model-value="inputValue"
          :type="method === 'totp' ? 'number' : 'text'"
          :maxlength="method === 'totp' ? 6 : 20"
          :placeholder="method === 'totp' ? '6 位动态码' : 'XXXX-XXXX-XXXX'"
          clearable
          @input="handleInput"
        />
        <text class="mfa__hint">{{ method === 'totp' ? totpHint : backupHint }}</text>

        <view v-if="canTrustDevice" class="mfa__trust">
          <view class="mfa__trust-row">
            <text class="mfa__trust-label">{{ trustedLabel }}</text>
            <wd-switch
              :model-value="trusted"
              :disabled="phase === 'verifying'"
              @change="handleTrustChange"
            />
          </view>
          <text class="mfa__hint">{{ trustedHint }}</text>
        </view>
        <text v-else class="mfa__hint">{{ backupTrustedHint }}</text>

        <view class="mfa__actions">
          <wd-button
            type="primary"
            block
            :disabled="phase === 'verifying' || !canSubmit"
            @click="handleSubmit"
          >
            {{ verifyLabel }}
          </wd-button>
        </view>

        <text v-if="error" class="mfa__error">{{ error }}</text>
        <text v-if="errorCode === 'MFA_REQUIRED'" class="mfa__hint">
          {{ mfaRequiredHint }}
        </text>
        <text v-if="sessionEnded" class="mfa__hint">{{ sessionEndedHint }}</text>

        <view class="mfa__links">
          <text v-if="sessionEnded" class="mfa__link" @tap="goLogin">{{ reloginLabel }}</text>
          <text class="mfa__link" @tap="goHome">{{ homeLabel }}</text>
        </view>
      </view>
    </view>
  </PageShell>
</template>

<style>
.mfa {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}

.mfa__card {
  padding: 32rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 24rpx;
  background-color: var(--app-surface);
}

.mfa__label {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
}

.mfa__hint {
  display: block;
  margin-top: 16rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.6;
}

.mfa__tabs {
  display: flex;
  gap: 12rpx;
  margin: 16rpx 0 28rpx;
}

.mfa__tab {
  flex: 1;
  padding: 16rpx 0;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  color: var(--app-text-secondary);
  font-size: 28rpx;
  text-align: center;
}

.mfa__tab--active {
  border-color: var(--app-primary, #4f6ef7);
  color: var(--app-primary, #4f6ef7);
  font-weight: 600;
}

.mfa__trust {
  margin-top: 24rpx;
  padding: 20rpx 24rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
}

.mfa__trust-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24rpx;
}

.mfa__trust-label {
  color: var(--app-text);
  font-size: 26rpx;
}

.mfa__actions {
  margin-top: 32rpx;
}

.mfa__actions wd-button + wd-button {
  margin-top: 16rpx;
}

.mfa__error {
  display: block;
  margin-top: 24rpx;
  color: var(--app-danger);
  font-size: 26rpx;
  line-height: 1.6;
}

.mfa__success {
  display: block;
  color: var(--app-primary, #4f6ef7);
  font-size: 30rpx;
  font-weight: 600;
  text-align: center;
}

.mfa__links {
  display: flex;
  gap: 24rpx;
  justify-content: center;
  margin-top: 28rpx;
}

.mfa__link {
  color: var(--app-primary, #4f6ef7);
  font-size: 26rpx;
}
</style>
