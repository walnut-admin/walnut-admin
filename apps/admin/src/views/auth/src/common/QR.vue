<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { signoutAPI } from '@/api/auth'
import {
  cancelQrTicketAPI,
  createQrTicketAPI,
  exchangeQrTicketAPI,
  getQrStatusAPI,
} from '@/api/auth/qr'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { createQrLoginController, maskUserName } from './qr-login'

/**
 * Web 扫码登录（计划 §3.3，替换原占位实现）。
 *
 * 组件本身只做模板绑定；状态机在 `./qr-login.ts`（可单测）。ticket 只活在本组件的
 * 控制器内存里：不写 localStorage / URL / 埋点；刷新页面即丢弃（服务端按 TTL 过期）。
 */
defineOptions({
  name: 'SignInWithQR',
  defaultView: false,
})

const emit = defineEmits<{ fallback: [] }>()

const { t } = useAppI18n()
const userStoreAuth = useAppStoreUserAuth()

const {
  phase,
  state,
  qrUrl,
  matchCode,
  approvedAccount,
  errorKey,
  busy,
  showQrCode,
  isApproved,
  isTerminal,
  secondsLeft,
  qrExpireSeconds,
  create,
  exchange,
  cancel,
  exitOtherSession,
  fallback,
  dispose,
} = createQrLoginController({
  api: {
    create: createQrTicketAPI,
    status: getQrStatusAPI,
    cancel: cancelQrTicketAPI,
    exchange: exchangeQrTicketAPI,
  },
  onAuthorized: (accessToken, sessionKey, sessionExportKey) =>
    userStoreAuth.ExecuteCoreFnAfterAuth(accessToken, sessionKey, sessionExportKey),
  // 40109：只撤当前设备 RT，不做全局静默登出；随后由控制器重新建票。
  onExitOtherSession: async () => {
    try {
      await signoutAPI({ _duplicateAuthRetried: true })
    } catch {
      // 离线 / 无 RT 时也继续刷新：服务端预检属 Q3，本页不重试、不静默登出。
    }
  },
  onFallback: () => emit('fallback'),
})

const countdownText = computed(() => t('qr.login.remaining', { seconds: secondsLeft.value }))

const terminalTextKey = computed(() => {
  switch (state.value) {
    case 'DENIED':
      return 'qr.login.denied'
    case 'CANCELLED':
      return 'qr.login.cancelled'
    case 'CONSUMED':
      return 'qr.login.consumed'
    case 'EXPIRED':
      return 'qr.login.expired'
    default:
      return 'qr.login.genericError'
  }
})

/**
 * 服务端只回掩码账号；本地「上次登录账号」是明文 —— 两侧都按同一规则掩码再比较。
 * 只有确实换了账号才提示「将切换为 <账号>」。
 */
const switchAccountHint = computed(() => {
  const remembered = userStoreAuth.getRemember?.userName
  if (!remembered || !approvedAccount.value) return null

  return maskUserName(remembered) === approvedAccount.value ? null : approvedAccount.value
})

onMounted(() => {
  // `n-tab-pane display-directive="show:lazy"` 保证本组件只在 tab 首次可见时挂载；
  // 因此这里的创建动作天然满足「仅在 tab 可见时创建 ticket」。
  void create()
})

onBeforeUnmount(dispose)
</script>

<template>
  <div class="mt-4 vstack items-center justify-center gap-y-2">
    <!-- 创建失败 / 50301：绝不渲染二维码，给降级出口 -->
    <template v-if="phase === 'unavailable'">
      <n-alert type="warning" :show-icon="true" class="text-left">
        {{ t('qr.login.unavailable') }}
      </n-alert>
      <n-text v-if="errorKey && errorKey !== 'qr.login.unavailable'" depth="3" class="text-xs">
        {{ t(errorKey) }}
      </n-text>
      <n-button type="primary" @click="fallback">
        {{ t('qr.login.fallback') }}
      </n-button>
    </template>

    <template v-else-if="phase === 'creating' || phase === 'idle'">
      <n-spin size="medium" />
    </template>

    <template v-else>
      <WQRCode
        v-if="showQrCode"
        :key="qrUrl"
        :url="qrUrl"
        :expire-seconds="qrExpireSeconds"
        :expired-text="t('qr.login.expired')"
        :refresh-text="t('qr.login.refresh')"
        @refresh="create"
      />

      <template v-if="isApproved">
        <n-alert type="success" :show-icon="true" class="text-left">
          {{ t('qr.login.approved', { account: approvedAccount }) }}
        </n-alert>

        <n-alert v-if="switchAccountHint" type="warning" :show-icon="true" class="text-left">
          {{ t('qr.login.switchHint', { account: switchAccountHint }) }}
        </n-alert>

        <n-alert v-if="errorKey" type="error" :show-icon="true" class="text-left">
          {{ t(errorKey) }}
        </n-alert>

        <n-button type="primary" :loading="busy" @click="exchange">
          {{ t('qr.login.enter') }}
        </n-button>
        <n-button text :disabled="busy" @click="cancel">
          {{ t('qr.login.notMe') }}
        </n-button>

        <!-- 40109：明确给「退出当前会话 / 换账号」，不自动重试、不静默登出 -->
        <template v-if="errorKey === 'qr.login.duplicateAuth'">
          <n-button type="warning" :loading="busy" @click="exitOtherSession">
            {{ t('qr.login.exitSession') }}
          </n-button>
          <n-button text :disabled="busy" @click="fallback">
            {{ t('qr.login.switchAccount') }}
          </n-button>
        </template>
      </template>

      <template v-else-if="isTerminal">
        <n-alert type="default" :show-icon="true" class="text-left">
          {{ t(terminalTextKey) }}
        </n-alert>
        <n-text v-if="errorKey" depth="3" class="text-xs">{{ t(errorKey) }}</n-text>
        <n-button type="primary" @click="create">
          {{ t('qr.login.refresh') }}
        </n-button>
      </template>

      <template v-else>
        <span class="text-sm">
          {{ state === 'ATTACHED' ? t('qr.login.attached') : t('qr.login.scanHint') }}
        </span>

        <span class="text-lg tracking-[0.4em] font-mono">{{ matchCode }}</span>
        <span class="text-xs text-gray-400">{{ countdownText }}</span>

        <n-text v-if="errorKey" type="error" class="text-xs">{{ t(errorKey) }}</n-text>
      </template>
    </template>
  </div>
</template>
