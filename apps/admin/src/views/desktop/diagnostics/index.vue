<script lang="ts" setup>
import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract'
import type {
  DesktopLoopbackDiscoveryResult,
  LoopbackLnaState,
  LoopbackPortProbeResult,
} from '@/utils/desktop/loopback-probe'
import { computed, onMounted, ref } from 'vue'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppRouter } from '@/router/index'
import { mainoutConst } from '@/router/routes/mainout'
import {
  getDesktopLoopbackBridge,
  lnaStateTextKey,
  probeOutcomeTextKey,
  statusPortsSummary,
} from '@/utils/desktop/desktop-diagnostics'
import { discoverDesktopLoopback, queryLoopbackLnaState } from '@/utils/desktop/loopback-probe'
import { DESKTOP_DIAGNOSTICS_TEXTS } from './messages'

/**
 * 桌面端 loopback 诊断页（AU-17 / D4b）。
 *
 * 壳内通过只读 IPC 读取 loopback 状态快照；外部浏览器仍可手动查询 LNA 权限态并做只读
 * hello 探测（不发送 intent、不自动触发任何网络请求）。所有 UI 文案走本地中英文兜底。
 */
defineOptions({
  name: 'DesktopDiagnostics',
  defaultView: false,
})

const { tr } = useAppFallbackI18n()
const router = useAppRouter()

function tx(key: keyof typeof DESKTOP_DIAGNOSTICS_TEXTS, params?: Record<string, unknown>): string {
  const [i18nKey, zh, en] = DESKTOP_DIAGNOSTICS_TEXTS[key]
  return tr(i18nKey, zh, en, params)
}

const bridge = getDesktopLoopbackBridge()
const status = ref<IWalnutAdminDesktopLoopbackStatus | null>(null)
const statusLoading = ref(false)
const statusError = ref('')

const lnaState = ref<LoopbackLnaState | null>(null)
const lnaBusy = ref(false)
const discovery = ref<DesktopLoopbackDiscoveryResult | null>(null)
const probing = ref(false)

async function loadStatus(): Promise<void> {
  if (bridge === null) return
  statusLoading.value = true
  statusError.value = ''
  try {
    status.value = await bridge.getLoopbackStatus()
  } catch {
    statusError.value = tx('readFailed')
  } finally {
    statusLoading.value = false
  }
}

async function checkLna(): Promise<void> {
  if (lnaBusy.value) return
  lnaBusy.value = true
  try {
    lnaState.value = await queryLoopbackLnaState()
  } catch {
    lnaState.value = 'unknown'
  } finally {
    lnaBusy.value = false
  }
}

async function runProbe(): Promise<void> {
  if (probing.value) return
  probing.value = true
  try {
    discovery.value = await discoverDesktopLoopback()
  } finally {
    probing.value = false
  }
}

function backToSignIn(): void {
  void router.push({ name: mainoutConst.auth.name })
}

const statusRows = computed(() => {
  const current = status.value
  if (current === null) return []

  const discoveryText = current.discovery.available
    ? `${current.discovery.port ?? '-'} · ${current.discovery.helloUrl ?? current.discovery.helloPath}`
    : tx('disabled')
  const stateText = current.degraded ? tx('degraded') : tx('healthy')

  return [
    { id: 'mode', label: tx('fieldMode'), value: current.mode },
    { id: 'origin', label: tx('fieldOrigin'), value: current.origin ?? '-' },
    {
      id: 'localApi',
      label: tx('fieldLocalApi'),
      value: current.localApiEnabled ? tx('enabled') : tx('disabled'),
    },
    { id: 'discovery', label: tx('fieldDiscovery'), value: discoveryText },
    { id: 'ports', label: tx('fieldPorts'), value: statusPortsSummary(current) },
    { id: 'reason', label: tx('fieldReason'), value: `${stateText} · ${current.degradedReason}` },
    {
      id: 'hints',
      label: tx('fieldHints'),
      value: `${tx('loopbackOnly')} · ${tx('lnaNotNeededShell')} · ${tx('lnaMayNeededBrowser')}`,
    },
  ]
})

const lnaText = computed(() =>
  lnaState.value === null ? tx('lnaNotQueried') : tx(lnaStateTextKey(lnaState.value)),
)

const probeSummary = computed(() => {
  const result = discovery.value
  if (result === null) return tx('probeNotRun')
  if (result.status === 'found') return tx('probeFoundDetail', { port: result.port })
  if (result.status === 'conflict') return tx('probeConflict')
  return tx('probeNotFound')
})

const conflictPortsText = computed(() => {
  const result = discovery.value
  if (result?.status !== 'conflict') return ''
  return tx('probeConflictPorts', { ports: result.ports.join(', ') })
})

const attempts = computed<LoopbackPortProbeResult[]>(() => discovery.value?.attempted ?? [])

function attemptText(attempt: LoopbackPortProbeResult): string {
  return `${attempt.port} · ${tx(probeOutcomeTextKey(attempt))}`
}

onMounted(() => {
  // 只读本地 IPC，不发起任何网络探测；浏览器探测一律等用户点击。
  void loadStatus()
})
</script>

<template>
  <div class="mx-auto max-w-2xl w-full p-6" data-testid="desktop-diagnostics">
    <n-card :title="tx('title')" class="text-left">
      <n-text depth="3" class="mb-4 block text-xs">{{ tx('subtitle') }}</n-text>

      <n-divider class="!my-3" />
      <div class="mb-2 hstack items-center justify-between">
        <h2 class="text-base font-medium">{{ tx('shellSection') }}</h2>
        <n-button
          v-if="bridge !== null"
          size="small"
          text
          :loading="statusLoading"
          data-testid="desktop-diagnostics-refresh"
          @click="loadStatus"
        >
          {{ tx('refresh') }}
        </n-button>
      </div>

      <n-alert
        v-if="bridge === null"
        type="info"
        :show-icon="true"
        data-testid="desktop-diagnostics-browser-only"
      >
        {{ tx('shellUnavailable') }}
      </n-alert>
      <template v-else>
        <n-alert v-if="statusError" type="error" :show-icon="true">{{ statusError }}</n-alert>
        <n-text v-else-if="statusLoading && status === null" depth="3" class="block text-xs">
          {{ tx('loading') }}
        </n-text>
        <dl
          v-else-if="status"
          class="grid grid-cols-[auto,1fr] gap-x-4 gap-y-2 text-sm"
          data-testid="desktop-loopback-status"
        >
          <template v-for="row in statusRows" :key="row.id">
            <dt class="text-gray-400">{{ row.label }}</dt>
            <dd class="break-all text-xs font-mono" :data-status-id="row.id">{{ row.value }}</dd>
          </template>
        </dl>
      </template>

      <n-divider class="!my-4" />
      <h2 class="mb-2 text-base font-medium">{{ tx('browserSection') }}</h2>

      <div class="vstack gap-y-3">
        <div class="hstack flex-wrap items-center gap-2">
          <n-button
            size="small"
            :loading="lnaBusy"
            data-testid="desktop-diagnostics-lna-query"
            @click="checkLna"
          >
            {{ tx('lnaQuery') }}
          </n-button>
          <span class="text-sm">
            {{ tx('lnaLabel') }}：<span class="font-medium" data-testid="desktop-lna-state">{{
              lnaText
            }}</span>
          </span>
        </div>

        <div class="hstack flex-wrap items-center gap-2">
          <n-button
            size="small"
            :loading="probing"
            data-testid="desktop-diagnostics-probe"
            @click="runProbe"
          >
            {{ probing ? tx('probing') : tx('probeButton') }}
          </n-button>
          <span class="text-sm" data-testid="desktop-probe-result">{{ probeSummary }}</span>
        </div>

        <n-alert v-if="discovery?.status === 'conflict'" type="warning" :show-icon="true">
          {{ conflictPortsText }}
        </n-alert>

        <div v-if="discovery !== null" class="text-xs" data-testid="desktop-probe-attempts">
          <span class="text-gray-400">{{ tx('attempts') }}：</span>
          <span v-if="attempts.length === 0">{{ tx('attemptsEmpty') }}</span>
          <span v-else>{{ attempts.map(attemptText).join('、') }}</span>
        </div>

        <n-text depth="3" class="block text-xs">{{ tx('hint') }}</n-text>
      </div>

      <div class="mt-4 hstack justify-end">
        <n-button size="small" text @click="backToSignIn">{{ tx('back') }}</n-button>
      </div>
    </n-card>
  </div>
</template>
