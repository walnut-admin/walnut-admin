<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { confirmQrTicketAPI, scanQrTicketAPI } from '@/api/auth/qr'
import { useAppI18n } from '@/locales/index'
import { mainoutConst } from '@/router/routes/mainout'
import { getCurrentSessionRealm } from '@/utils/auth/session-realm'
import {
  subscribePendingQrDeepLinkTicket,
  takePendingQrDeepLinkTicket,
} from '@/utils/desktop/qr-deep-link'
import {
  createQrConfirmController,
  focusDenyButton,
  parseQrConfirmTicket,
  QR_CONFIRM_DENY_BUTTON_ID,
  resolveQrConfirmRealmLabelKey,
} from './qr-confirm'

/**
 * QR 确认页（计划 §3.4 / §7.3 Q2）：需要已登录会话（`_auth: true`，admin / app 双域；
 * 同域确认矩阵由服务端按票校验），只消费服务端 `QrScanResponse`，不持有发起端
 * AT / RT / sessionKey。ticket 来自桌面壳深链内存槽（优先，不进 URL / 存储 / 日志）
 * 或直接打开的 `#t=<ticket>` fragment；深链绝不自动 approve / 登录，默认焦点在
 * 「拒绝」，approve / deny 都由用户显式点击。
 */
defineOptions({
  name: 'QrConfirm',
})

const { t, locale } = useAppI18n()
const route = useRoute()
const router = useRouter()

const { phase, scan, errorKey, busy, secondsLeft, load, approve, deny, dispose } =
  createQrConfirmController({
    api: {
      scan: scanQrTicketAPI,
      confirm: confirmQrTicketAPI,
    },
  })

const localeTag = computed(() => locale.value.replace('_', '-'))
const currentRealmLabelKey = computed(() => resolveQrConfirmRealmLabelKey(getCurrentSessionRealm()))

function formatTime(value: number): string {
  return value > 0 ? new Date(value).toLocaleString(localeTag.value) : '-'
}

const canDecide = computed(() => phase.value === 'ready')

function onBackToSignIn() {
  void router.push({ name: mainoutConst.auth.name })
}

async function loadTicket(ticket: string | null) {
  await load(ticket)

  if (phase.value === 'ready') {
    // 默认焦点 = 拒绝；等 v-if 分支渲染出按钮后再聚焦。
    await nextTick()
    focusDenyButton()
  }
}

let unsubscribeDeepLink: (() => void) | null = null

onMounted(async () => {
  // 先订阅再消费：已挂载时后到的深链也能替换当前 ticket（无需刷新/重挂载）。
  unsubscribeDeepLink = subscribePendingQrDeepLinkTicket(() => {
    const pending = takePendingQrDeepLinkTicket()
    if (pending !== null) void loadTicket(pending.ticket)
  })

  const pending = takePendingQrDeepLinkTicket()
  if (pending !== null) {
    await loadTicket(pending.ticket)
    return
  }

  await loadTicket(parseQrConfirmTicket(route.hash))
})

onBeforeUnmount(() => {
  unsubscribeDeepLink?.()
  unsubscribeDeepLink = null
  dispose()
})
</script>

<template>
  <div class="mx-auto max-w-xl w-full p-6">
    <n-card :title="t('qr.confirm.title')" class="text-left">
      <template v-if="phase === 'loading' || phase === 'idle'">
        <div class="hstack items-center gap-x-3">
          <n-spin size="small" />
          <span>{{ t('qr.confirm.loading') }}</span>
        </div>
      </template>

      <template v-else-if="phase === 'error'">
        <n-alert type="error" :show-icon="true">
          {{ t(errorKey ?? 'qr.confirm.invalid') }}
        </n-alert>
        <div class="mt-4 hstack justify-end">
          <n-button @click="onBackToSignIn">{{ t('qr.confirm.back') }}</n-button>
        </div>
      </template>

      <template v-else>
        <div class="vstack gap-y-4">
          <n-alert type="info" :show-icon="true">
            {{ t('qr.confirm.action') }}
          </n-alert>

          <dl class="grid grid-cols-[auto,1fr] gap-x-4 gap-y-2 text-sm">
            <dt class="text-gray-400">{{ t('qr.confirm.site') }}</dt>
            <dd class="break-all font-medium">{{ scan?.origin || t('qr.confirm.unknown') }}</dd>

            <dt class="text-gray-400">{{ t('qr.confirm.browser') }}</dt>
            <dd class="break-all">{{ scan?.uaLabel || t('qr.confirm.unknown') }}</dd>

            <dt class="text-gray-400">{{ t('qr.confirm.region') }}</dt>
            <dd>{{ scan?.region || t('qr.confirm.unknown') }}</dd>

            <dt class="text-gray-400">{{ t('qr.confirm.time') }}</dt>
            <dd>{{ formatTime(scan?.createdAt ?? 0) }}</dd>

            <dt class="text-gray-400">{{ t('qr.confirm.account') }}</dt>
            <dd>{{ scan?.account.userNameMasked || t('qr.confirm.unknown') }}</dd>

            <dt class="text-gray-400">{{ t('qr.confirm.realm') }}</dt>
            <dd data-testid="qr-confirm-realm">{{ t(currentRealmLabelKey) }}</dd>
          </dl>

          <n-text depth="3" class="text-xs">
            {{ t('qr.confirm.realmHint') }}
          </n-text>

          <n-divider class="!my-2" />

          <div class="vstack items-center gap-y-1">
            <span class="text-sm text-gray-400">{{ t('qr.confirm.matchCode') }}</span>
            <span class="text-2xl tracking-[0.5em] font-mono">{{ scan?.matchCode }}</span>
            <span class="text-center text-xs text-gray-400">{{ t('qr.confirm.matchHint') }}</span>
            <span v-if="phase !== 'approved' && phase !== 'denied'" class="text-xs text-gray-400">
              {{ t('qr.confirm.remaining', { seconds: secondsLeft }) }}
            </span>
          </div>

          <n-alert type="warning" :show-icon="true">
            {{ t('qr.confirm.securityTip') }}
          </n-alert>

          <n-alert v-if="errorKey" type="error" :show-icon="true">
            {{ t(errorKey) }}
          </n-alert>

          <template v-if="phase === 'approved'">
            <n-alert type="success" :show-icon="true">{{ t('qr.confirm.approved') }}</n-alert>
          </template>

          <template v-else-if="phase === 'denied'">
            <n-alert type="default" :show-icon="true">{{ t('qr.confirm.denied') }}</n-alert>
          </template>

          <div v-else class="hstack justify-end gap-x-3">
            <!-- 默认焦点在拒绝；approve 是显式的高风险动作 -->
            <n-button :id="QR_CONFIRM_DENY_BUTTON_ID" :disabled="!canDecide || busy" @click="deny">
              {{ t('qr.confirm.deny') }}
            </n-button>
            <n-button type="primary" :disabled="!canDecide" :loading="busy" @click="approve">
              {{ t('qr.confirm.approve') }}
            </n-button>
          </div>
        </div>
      </template>
    </n-card>
  </div>
</template>
