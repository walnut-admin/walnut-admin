<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { signoutAPI } from '@/api/auth'
import { useAppI18n } from '@/locales/index'
import { useAppStoreSettingBackend } from '@/store/modules/app/app-setting-backend'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import {
  canAttemptDesktopDeepLink,
  deviceLoginApi,
  getDesktopDeviceBridge,
  isDesktopShell,
} from '@/utils/desktop/device-login'
import { createDeviceLoginFlowController } from '@/utils/desktop/device-login-flow'

/**
 * 登录页「使用本机桌面端登录」入口（计划 §4.9）。
 *
 * 首期只做深链-only：点击后才创建 intent 并打开 `walnut-admin://auth/device`，
 * 不做 LNA / loopback 探测。浏览器无法可靠判断协议是否已安装，3s 无响应由 flow 提示
 * 「没有反应？改用验证码」。桌面壳内额外要求本机设备密钥可用（否则主进程无法签名确认）。
 * 未开启 `app.auth.deviceLogin` / 桌面密钥不可用时组件不渲染。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
defineOptions({
  name: 'DesktopLoginButton',
  defaultView: false,
})

const emit = defineEmits<{ fallback: [] }>()

const { t } = useAppI18n()
const settings = useAppStoreSettingBackend()
const userStoreAuth = useAppStoreUserAuth()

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
})

const {
  phase,
  state,
  matchCode,
  errorKey,
  busy,
  noResponse,
  isAttached,
  isTerminal,
  secondsLeft,
  start,
  retry,
  cancel,
  exitOtherSession,
  fallback,
  dispose,
} = flow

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

    <template v-else>
      <n-spin size="small" />
      <n-text class="mt-1 block text-sm">
        {{ isAttached ? t('device.login.attached') : t('device.login.opening') }}
      </n-text>

      <n-text v-if="matchCode !== ''" class="mt-1 block text-lg tracking-[0.4em] font-mono">
        {{ matchCode }}
      </n-text>
      <n-text depth="3" class="block text-xs">{{ countdownText }}</n-text>

      <n-alert v-if="noResponse" type="info" :show-icon="true" class="mt-2 text-left">
        {{ t('device.login.noResponse') }}
      </n-alert>

      <div class="mt-2 flex items-center justify-center gap-x-2">
        <n-button size="small" text @click="fallback">
          {{ t('device.login.fallback') }}
        </n-button>
        <n-button size="small" text @click="cancel">
          {{ t('device.login.cancel') }}
        </n-button>
      </div>
    </template>
  </div>
</template>
