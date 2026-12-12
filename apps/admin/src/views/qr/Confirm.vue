<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { confirmQrTicketAPI, scanQrTicketAPI } from '@/api/auth/qr'
import { useAppI18n } from '@/locales/index'
import { mainoutConst } from '@/router/routes/mainout'
import {
  createQrConfirmController,
  focusDenyButton,
  parseQrConfirmTicket,
  QR_CONFIRM_DENY_BUTTON_ID,
} from './qr-confirm'

/**
 * QR 确认页（计划 §3.4 / §7.3 Q2）。
 *
 * - 需要 admin 登录（路由 `_auth: true`）；
 * - 只消费服务端 `QrScanResponse`，**不展示 / 不持有** 发起端 Web AT / RT / sessionKey；
 * - ticket 只从 URL fragment `#t=<ticket>` 读取（不进 query / path / Referrer）；
 * - 默认焦点在「拒绝」，approve / deny 都是显式动作。
 *
 * 打开方式：`/qr/confirm#t=<ticket>`（App / 桌面壳扫码后转交 ticket）。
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

function formatTime(value: number): string {
  return value > 0 ? new Date(value).toLocaleString(localeTag.value) : '-'
}

const canDecide = computed(() => phase.value === 'ready')

function onBackToSignIn() {
  void router.push({ name: mainoutConst.auth.name })
}

onMounted(async () => {
  await load(parseQrConfirmTicket(route.hash))

  if (phase.value === 'ready') {
    // 默认焦点 = 拒绝；等 v-if 分支渲染出按钮后再聚焦。
    await nextTick()
    focusDenyButton()
  }
})

onBeforeUnmount(dispose)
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
          </dl>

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
