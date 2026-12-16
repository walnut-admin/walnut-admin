<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { signoutAPI } from '@/api/auth'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppI18n } from '@/locales/index'
import { useAppRouter } from '@/router/index'
import { mainoutConst } from '@/router/routes/mainout'
import { useAppStoreSettingBackend } from '@/store/modules/app/app-setting-backend'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import {
  canAttemptDesktopDeepLink,
  deviceLoginApi,
  getDesktopDeviceBridge,
  isDesktopShell,
} from '@/utils/desktop/device-login'
import { createDeviceLoginFlowController } from '@/utils/desktop/device-login-flow'
import { probeAndDeliverDesktopIntent, queryLoopbackLnaState } from '@/utils/desktop/loopback-probe'

/**
 * 登录页「使用本机桌面端登录」入口（计划 §4.9）。
 *
 * D4a：点击后创建 intent 并打开深链，3s 无响应提示改用验证码。
 * D4b：外部浏览器先查 LNA 权限，再探测固定端口 hello + POST intent；202 展示已通知，
 * 被拒提示站点设置并提供深链按钮，任何失败降级深链。壳内同源不走探测，要求设备密钥可用。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
defineOptions({
  name: 'DesktopLoginButton',
  defaultView: false,
})

const emit = defineEmits<{ fallback: [] }>()

const { t } = useAppI18n()
const { tr } = useAppFallbackI18n()
const settings = useAppStoreSettingBackend()
const userStoreAuth = useAppStoreUserAuth()
const router = useAppRouter()

const desktopShell = ref(isDesktopShell())
const desktopKeyAvailable = ref(!desktopShell.value)
const deepLinkAvailable = ref(desktopShell.value || canAttemptDesktopDeepLink())

const flow = createDeviceLoginFlowController({
  api: deviceLoginApi,
  onAuthorized: (accessToken, sessionKey) =>
    userStoreAuth.ExecuteCoreFnAfterAuth(accessToken, sessionKey),
  onFallback: () => emit('fallback'),
  // 40109：只撤当前设备 RT，不做全局静默登出；随后由 flow 重新发起。
  onExitOtherSession: async () => {
    try {
      await signoutAPI({ _duplicateAuthRetried: true })
    } catch {
      // 离线 / 无 RT 时也继续重试：服务端预检属 Q3，本页不越过策略自行登录。
    }
  },
  // 桌面壳内页面与 loopback 同源，不需要 LNA / 端口探测（壳内设备登录走本地桥）。
  loopback: desktopShell.value
    ? undefined
    : {
        queryLnaState: () => queryLoopbackLnaState(),
        deliverIntent: (intentId, challenge) => probeAndDeliverDesktopIntent(intentId, challenge),
      },
})

const {
  phase,
  state,
  matchCode,
  errorKey,
  busy,
  noResponse,
  delivery,
  loopbackProbe,
  loopbackTimedOut,
  isProbing,
  isAttached,
  isLoopbackAccepted,
  isLnaDenied,
  isTerminal,
  secondsLeft,
  start,
  retry,
  cancel,
  exitOtherSession,
  fallback,
  useDeepLink,
  dispose,
} = flow

function openDiagnostics(): void {
  void router.push({ name: mainoutConst.desktopDiagnostics.name })
}

const showProbeFallbackHint = computed(
  () =>
    delivery.value === 'deeplink' &&
    loopbackProbe.value !== null &&
    !loopbackProbe.value.accepted &&
    !noResponse.value,
)

/** 浏览器内看服务端开关与「可尝试深链」的浏览器类型；桌面壳内再要求设备密钥可用 */
const visible = computed(
  () =>
    Boolean(settings.getDeviceLoginEnabled) && deepLinkAvailable.value && desktopKeyAvailable.value,
)

const countdownText = computed(() => t('device.login.remaining', { seconds: secondsLeft.value }))

const terminalTextKey = computed(() => {
  switch (state.value) {
    case 'DENIED':
      return 'device.login.denied'
    case 'CANCELLED':
      return 'device.login.cancelled'
    case 'EXPIRED':
      return 'device.login.expired'
    default:
      return 'device.login.genericError'
  }
})

onMounted(() => {
  if (!desktopShell.value) return

  const bridge = getDesktopDeviceBridge()
  if (bridge === null) {
    desktopKeyAvailable.value = false
    return
  }

  void bridge
    .getDeviceKeyInfo()
    .then((info) => {
      // Linux basic_text / safeStorage 不可用时主进程会返回 available=false：
      // 这种壳无法完成原生签名，入口不渲染（浏览器端仍有独立入口）。
      desktopKeyAvailable.value = info.available && info.keyId !== null && info.publicKey !== null
    })
    .catch(() => {
      desktopKeyAvailable.value = false
    })
})

onBeforeUnmount(dispose)
</script>

<template>
  <div v-if="visible" class="mt-2 w-full text-center">
    <template v-if="phase === 'idle'">
      <n-button class="w-full" secondary type="primary" @click="start">
        {{ t('device.login.button') }}
      </n-button>
      <n-text depth="3" class="mt-1 block text-xs">
        {{ t('device.login.buttonHint') }}
      </n-text>
    </template>

    <template v-else-if="phase === 'creating'">
      <n-spin size="small" />
      <n-text depth="3" class="mt-1 block text-xs">{{ t('device.login.opening') }}</n-text>
    </template>

    <template v-else-if="isProbing">
      <n-spin size="small" />
      <n-text depth="3" class="mt-1 block text-xs" data-testid="desktop-loopback-probing">
        {{ tr('device.login.probing', '正在探测本机桌面端…', 'Looking for the desktop app…') }}
      </n-text>
    </template>

    <template v-else-if="phase === 'claimed'">
      <n-alert type="success" :show-icon="true" class="text-left">
        {{ t('device.login.approved') }}
      </n-alert>
    </template>

    <template v-else-if="phase === 'unavailable' || isTerminal">
      <n-alert type="warning" :show-icon="true" class="text-left">
        {{ t(errorKey ?? terminalTextKey) }}
      </n-alert>

      <div class="mt-2 flex items-center justify-center gap-x-2">
        <n-button size="small" type="primary" :disabled="busy" @click="retry">
          {{ t('device.login.retry') }}
        </n-button>
        <n-button size="small" text :disabled="busy" @click="fallback">
          {{ t('device.login.fallback') }}
        </n-button>
      </div>

      <!-- 40109：明确给「退出当前会话 / 换账号」，不自动重试、不静默登出 -->
      <div
        v-if="errorKey === 'device.login.duplicateAuth'"
        class="mt-2 flex justify-center gap-x-2"
      >
        <n-button size="small" type="warning" :loading="busy" @click="exitOtherSession">
          {{ t('device.login.exitSession') }}
        </n-button>
        <n-button size="small" text :disabled="busy" @click="fallback">
          {{ t('device.login.switchAccount') }}
        </n-button>
      </div>
    </template>

    <template v-else-if="isLnaDenied">
      <n-alert type="warning" :show-icon="true" class="text-left" data-testid="desktop-lna-denied">
        {{
          tr(
            'device.login.lnaDenied',
            '浏览器已禁止访问本机网络。请在站点设置中允许「本机网络访问」后重试，或使用深链登录。',
            'Local network access is blocked. Allow it for this site in browser settings and retry, or use the deep link.',
          )
        }}
      </n-alert>

      <div class="mt-2 flex items-center justify-center gap-x-2">
        <n-button size="small" type="primary" :disabled="busy" @click="retry">
          {{ t('device.login.retry') }}
        </n-button>
        <n-button size="small" :disabled="busy" @click="useDeepLink">
          {{ tr('device.login.useDeepLink', '使用深链登录', 'Use deep link') }}
        </n-button>
        <n-button size="small" text :disabled="busy" @click="fallback">
          {{ t('device.login.fallback') }}
        </n-button>
      </div>
    </template>

    <template v-else>
      <n-spin size="small" />
      <n-text class="mt-1 block text-sm" data-testid="desktop-login-delivery">
        {{
          isLoopbackAccepted
            ? tr(
                'device.login.loopbackAccepted',
                '已通知桌面端，请在桌面端确认',
                'The desktop app was notified. Confirm the sign-in there.',
              )
            : isAttached
              ? t('device.login.attached')
              : t('device.login.opening')
        }}
      </n-text>

      <n-text v-if="matchCode !== ''" class="mt-1 block text-lg tracking-[0.4em] font-mono">
        {{ matchCode }}
      </n-text>
      <n-text depth="3" class="block text-xs">{{ countdownText }}</n-text>

      <n-alert v-if="noResponse" type="info" :show-icon="true" class="mt-2 text-left">
        {{ t('device.login.noResponse') }}
      </n-alert>

      <n-alert v-if="loopbackTimedOut" type="warning" :show-icon="true" class="mt-2 text-left">
        {{
          tr(
            'device.login.loopbackTimeout',
            '桌面端未在 60 秒内确认，可重试或改用其他登录方式。',
            'The desktop app did not confirm within 60 seconds. Retry or use another sign-in method.',
          )
        }}
      </n-alert>

      <n-text
        v-if="showProbeFallbackHint"
        depth="3"
        class="mt-1 block text-xs"
        data-testid="desktop-loopback-fallback-hint"
      >
        {{
          tr(
            'device.login.loopbackFallback',
            '未能通过本机端口通知桌面端，已改用深链唤起。',
            'Could not reach the desktop app on its local port; opened the deep link instead.',
          )
        }}
      </n-text>

      <div class="mt-2 flex items-center justify-center gap-x-2">
        <n-button v-if="loopbackTimedOut" size="small" type="primary" @click="retry">
          {{ t('device.login.retry') }}
        </n-button>
        <n-button size="small" text @click="fallback">
          {{ t('device.login.fallback') }}
        </n-button>
        <n-button size="small" text @click="cancel">
          {{ t('device.login.cancel') }}
        </n-button>
      </div>
    </template>

    <div class="mt-3 text-center">
      <n-button text size="tiny" data-testid="desktop-diagnostics-link" @click="openDiagnostics">
        {{ tr('device.login.diagnostics', '本机桌面端诊断', 'Desktop diagnostics') }}
      </n-button>
    </div>
  </div>
</template>
