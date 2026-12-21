<script lang="ts" setup>
import type { IMonitorOpsDetailRow, IMonitorOpsSignalSummary } from './ops-overview'
import type { MonitorOpsOverview, MonitorOpsSignalKey } from '@/api/app/monitor/ops'
import { NAlert, NButton, NCard, NEmpty, NSkeleton, NTag } from 'naive-ui'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { monitorOpsOverviewAPI } from '@/api/app/monitor/ops'
import { useAppFallbackI18n } from '@/locales/fallback'
import {
  MONITOR_OPS_QUICK_LINKS,
  OPS_OVERVIEW_SIGNAL_TEXT_KEYS,
  OPS_OVERVIEW_TEXTS,
} from './messages'
import {
  buildMonitorOpsDetailRows,
  buildMonitorOpsSignalSummaries,
  formatMonitorOpsBytes,
  formatMonitorOpsCount,
  formatMonitorOpsDuration,
  formatMonitorOpsHeartbeat,
  formatMonitorOpsLatency,
  formatMonitorOpsLoad,
  formatMonitorOpsTimestamp,
  hasMonitorOpsSignalRows,
  MONITOR_OPS_DETAIL_ROW_LIMIT,
  MONITOR_OPS_POLL_INTERVAL_MS,
} from './ops-overview'

/**
 * 运维总览（只读，折进现有「服务监控」页顶部；Round12 / task-97 MVP A）。
 *
 * - 只读 GET；无任何写 / 清理 / 踢人按钮；无趋势图、无客户端可控 selector。
 * - 20s 轮询；`document.visibilityState === 'hidden'` 时停表，回到可见立即刷新并恢复；
 *   `onBeforeUnmount` 清理定时器与 visibilitychange 监听（避免泄漏 / 卸载后继续请求）。
 * - 只渲染 server 白名单字段（不 JSON.stringify 整个响应；不渲染 hostname / IP / token 等）。
 * - 错误只显示「无法读取运维数据」，不展示原始异常 message；轮询失败时保留上一次成功快照。
 * - 文案走 `useAppFallbackI18n().tr` + 本页 messages fallback（零 seed）；显式 import，无隐式全局。
 */

defineOptions({
  name: 'AppMonitorServerOpsOverview',
})

const { tr } = useAppFallbackI18n()

function text(key: keyof typeof OPS_OVERVIEW_TEXTS, params?: Record<string, unknown>): string {
  const [i18nKey, zh_CN, en_US] = OPS_OVERVIEW_TEXTS[key]
  return tr(i18nKey, zh_CN, en_US, params)
}

const overview = ref<MonitorOpsOverview | null>(null)
const loading = ref(false)
const loadFailed = ref(false)

let pollTimer: ReturnType<typeof setInterval> | null = null
let disposed = false
let requestInFlight = false

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function startPolling(): void {
  stopPolling()
  if (disposed || document.visibilityState === 'hidden') return
  pollTimer = setInterval(() => {
    void loadOverview(true)
  }, MONITOR_OPS_POLL_INTERVAL_MS)
}

async function loadOverview(silent = false): Promise<void> {
  if (disposed || requestInFlight) return
  requestInFlight = true
  if (!silent) loading.value = true

  try {
    const data = await monitorOpsOverviewAPI()
    if (disposed) return
    overview.value = data
    loadFailed.value = false
  } catch {
    // 不展示原始异常（可能是网络 / 权限 / 服务端错误）；只切到统一错误文案
    if (disposed) return
    loadFailed.value = true
  } finally {
    requestInFlight = false
    if (!disposed) loading.value = false
  }
}

function refresh(): void {
  if (requestInFlight) return
  void loadOverview(false)
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') {
    stopPolling()
    return
  }
  if (disposed) return
  void loadOverview(true)
  startPolling()
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  void loadOverview(false)
  startPolling()
})

onBeforeUnmount(() => {
  disposed = true
  stopPolling()
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

const signalSummaries = computed<IMonitorOpsSignalSummary[]>(() =>
  buildMonitorOpsSignalSummaries(overview.value?.signals),
)
const hasSignals = computed(() => hasMonitorOpsSignalRows(signalSummaries.value))
const detail = computed<{ rows: IMonitorOpsDetailRow[]; truncated: boolean }>(() =>
  buildMonitorOpsDetailRows(overview.value?.signals, MONITOR_OPS_DETAIL_ROW_LIMIT),
)

function signalTitle(key: MonitorOpsSignalKey): string {
  return text(OPS_OVERVIEW_SIGNAL_TEXT_KEYS[key])
}

function signalSummaryValue(summary: IMonitorOpsSignalSummary): string {
  if (summary.rows.length === 0) return '—'
  if (summary.key === 'eventBusUp') {
    return summary.total >= 1 ? text('statusUp') : text('statusDown')
  }
  if (summary.key === 'workerHeartbeat') {
    return summary.total > 0 ? formatMonitorOpsHeartbeat(summary.total) : text('statusNever')
  }
  return formatMonitorOpsCount(summary.total)
}

function healthLabel(status: MonitorOpsOverview['health']['status']): string {
  return status === 'ok' ? text('healthOk') : text('healthDegraded')
}

function dependencyLabel(status: 'up' | 'down'): string {
  return status === 'up' ? text('statusUp') : text('statusDown')
}
</script>

<template>
  <NCard
    class="ops-overview"
    size="small"
    :segmented="{ content: true }"
    data-testid="ops-overview"
  >
    <template #header>
      <div class="ops-header">
        <span class="ops-title">{{ text('title') }}</span>
        <NTag size="small" :bordered="false" type="info">{{ text('badgeReadonly') }}</NTag>
      </div>
    </template>

    <template #header-extra>
      <div class="ops-header-extra">
        <NTag
          v-if="overview"
          size="small"
          :bordered="false"
          :type="overview.health.status === 'ok' ? 'success' : 'warning'"
          data-testid="ops-health-status"
        >
          {{ healthLabel(overview.health.status) }}
        </NTag>
        <NButton
          size="tiny"
          secondary
          :loading="loading"
          :disabled="loading"
          data-testid="ops-refresh"
          @click="refresh"
        >
          {{ text('refresh') }}
        </NButton>
      </div>
    </template>

    <p class="ops-subtitle">{{ text('subtitle') }}</p>

    <div v-if="overview === null && loading" class="ops-loading" data-testid="ops-loading">
      <p class="ops-loading-text">{{ text('loading') }}</p>
      <NSkeleton text :repeat="3" />
      <NSkeleton text :repeat="3" />
    </div>

    <div v-else-if="overview === null" class="ops-error" data-testid="ops-error" role="alert">
      <NAlert type="warning" :bordered="false" :title="text('loadError')">
        {{ text('loadErrorHint') }}
      </NAlert>
      <NButton size="small" data-testid="ops-retry" @click="refresh">
        {{ text('retry') }}
      </NButton>
    </div>

    <template v-else>
      <NAlert
        v-if="loadFailed"
        class="ops-stale"
        type="warning"
        :bordered="false"
        :show-icon="false"
        data-testid="ops-stale"
      >
        {{ text('refreshError') }}
      </NAlert>

      <div class="ops-grid">
        <section class="ops-panel" data-testid="ops-health">
          <h4 class="ops-panel-title">{{ text('healthTitle') }}</h4>

          <ul class="ops-health-list">
            <li class="ops-health-item" data-testid="ops-health-pg">
              <span
                class="ops-dot"
                :class="overview.health.pg === 'up' ? 'is-up' : 'is-down'"
                aria-hidden="true"
              />
              <span class="ops-health-name">{{ text('healthPg') }}</span>
              <span class="ops-health-state">{{ dependencyLabel(overview.health.pg) }}</span>
              <span class="ops-muted">{{
                formatMonitorOpsLatency(overview.health.latencyMs.pg)
              }}</span>
            </li>
            <li class="ops-health-item" data-testid="ops-health-redis">
              <span
                class="ops-dot"
                :class="overview.health.redis === 'up' ? 'is-up' : 'is-down'"
                aria-hidden="true"
              />
              <span class="ops-health-name">{{ text('healthRedis') }}</span>
              <span class="ops-health-state">{{ dependencyLabel(overview.health.redis) }}</span>
              <span class="ops-muted">
                {{ formatMonitorOpsLatency(overview.health.latencyMs.redis) }}
              </span>
            </li>
          </ul>

          <dl class="ops-kv">
            <div class="ops-kv-row">
              <dt>{{ text('instanceLabel') }}</dt>
              <dd data-testid="ops-instance-env">{{ overview.instance.env }}</dd>
            </div>
            <div class="ops-kv-row">
              <dt>{{ text('nodeLabel') }}</dt>
              <dd data-testid="ops-instance-node">{{ overview.instance.node }}</dd>
            </div>
            <div class="ops-kv-row">
              <dt>{{ text('uptimeLabel') }}</dt>
              <dd data-testid="ops-instance-uptime">
                {{ formatMonitorOpsDuration(overview.instance.uptimeSec) }}
              </dd>
            </div>
            <div class="ops-kv-row">
              <dt>{{ text('rssLabel') }}</dt>
              <dd data-testid="ops-process-rss">
                {{ formatMonitorOpsBytes(overview.process.rssBytes) }}
              </dd>
            </div>
            <div class="ops-kv-row">
              <dt>{{ text('heapLabel') }}</dt>
              <dd data-testid="ops-process-heap">
                {{ formatMonitorOpsBytes(overview.process.heapUsedBytes) }} /
                {{ formatMonitorOpsBytes(overview.process.heapTotalBytes) }}
              </dd>
            </div>
            <div class="ops-kv-row">
              <dt>{{ text('loadLabel') }}</dt>
              <dd data-testid="ops-process-load">
                {{ formatMonitorOpsLoad(overview.process.loadAvg1m) }}
              </dd>
            </div>
            <div class="ops-kv-row">
              <dt>{{ text('generatedAtLabel') }}</dt>
              <dd data-testid="ops-generated-at">
                {{ formatMonitorOpsTimestamp(overview.generatedAt) }}
              </dd>
            </div>
          </dl>

          <p class="ops-note" data-testid="ops-cache-note">
            {{ overview.cached ? text('cachedNote') : text('freshNote') }}
          </p>
        </section>

        <section class="ops-panel" data-testid="ops-signals">
          <h4 class="ops-panel-title">{{ text('signalsTitle') }}</h4>

          <div v-if="!hasSignals" class="ops-empty" data-testid="ops-signals-empty">
            <NEmpty :description="text('signalsEmpty')" />
          </div>

          <template v-else>
            <ul class="ops-signal-list">
              <li
                v-for="summary in signalSummaries"
                :key="summary.key"
                class="ops-signal-item"
                :data-testid="`ops-signal-${summary.key}`"
              >
                <span class="ops-signal-name">{{ signalTitle(summary.key) }}</span>
                <span class="ops-signal-value">{{ signalSummaryValue(summary) }}</span>
                <span class="ops-muted ops-signal-count">
                  {{ text('signalsRows', { count: summary.rows.length }) }}
                </span>
              </li>
            </ul>

            <p
              v-if="overview.truncatedSignals.length > 0"
              class="ops-note ops-warn"
              data-testid="ops-truncated"
            >
              {{ text('signalsTruncated') }}
            </p>

            <details
              v-if="detail.rows.length > 0"
              class="ops-details"
              data-testid="ops-signal-details"
            >
              <summary>{{ text('signalsDetailTitle') }}</summary>
              <table class="ops-table">
                <thead>
                  <tr>
                    <th>{{ text('signalsColumnMetric') }}</th>
                    <th>{{ text('signalsColumnLabels') }}</th>
                    <th class="ops-right">{{ text('signalsColumnValue') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, index) in detail.rows" :key="`${row.key}-${index}`">
                    <td>{{ signalTitle(row.key) }}</td>
                    <td class="ops-labels">{{ row.labels }}</td>
                    <td class="ops-right">{{ formatMonitorOpsCount(row.value) }}</td>
                  </tr>
                </tbody>
              </table>
              <p v-if="detail.truncated" class="ops-note">
                {{ text('signalsDetailTruncated', { count: detail.rows.length }) }}
              </p>
            </details>
          </template>

          <p class="ops-note">{{ text('signalsInstanceNote') }}</p>
        </section>

        <section class="ops-panel" data-testid="ops-quick-links">
          <h4 class="ops-panel-title">{{ text('quickTitle') }}</h4>
          <ul class="ops-quick-list">
            <li v-for="link in MONITOR_OPS_QUICK_LINKS" :key="link.key">
              <RouterLink class="ops-quick-link" :to="link.to">{{ text(link.key) }}</RouterLink>
            </li>
          </ul>
          <p class="ops-note">{{ text('quickNote') }}</p>
        </section>
      </div>
    </template>
  </NCard>
</template>

<style scoped>
.ops-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ops-title {
  font-size: 16px;
  font-weight: 600;
}

.ops-header-extra {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ops-subtitle {
  margin: 0 0 12px;
  font-size: 12px;
  opacity: 0.65;
}

.ops-loading {
  display: grid;
  gap: 12px;
  padding: 4px 0;
}

.ops-loading-text {
  margin: 0;
  font-size: 12px;
  opacity: 0.65;
}

.ops-error {
  display: grid;
  gap: 12px;
  justify-items: start;
}

.ops-stale {
  margin-bottom: 12px;
}

.ops-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
  align-items: start;
}

.ops-panel {
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid rgba(128, 128, 128, 0.22);
  border-radius: 8px;
}

.ops-panel-title {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.ops-health-list {
  display: grid;
  gap: 6px;
  margin: 0 0 10px;
  padding: 0;
  list-style: none;
}

.ops-health-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.ops-dot {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #999;
}

.ops-dot.is-up {
  background: #18a058;
}

.ops-dot.is-down {
  background: #d03050;
}

.ops-health-name {
  font-weight: 500;
}

.ops-health-state {
  font-size: 12px;
}

.ops-health-item .ops-muted {
  margin-left: auto;
}

.ops-muted {
  font-size: 12px;
  opacity: 0.62;
}

.ops-kv {
  display: grid;
  gap: 6px;
  margin: 0;
}

.ops-kv-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
}

.ops-kv dt {
  opacity: 0.62;
}

.ops-kv dd {
  margin: 0;
  overflow-wrap: anywhere;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ops-note {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.6;
}

.ops-warn {
  color: #d48806;
  opacity: 1;
}

.ops-signal-list {
  display: grid;
  gap: 5px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ops-signal-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
}

.ops-signal-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ops-signal-value {
  flex: none;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ops-signal-count {
  flex: none;
  white-space: nowrap;
}

.ops-empty {
  padding: 16px 0;
}

.ops-details {
  margin-top: 10px;
  font-size: 12px;
}

.ops-details summary {
  cursor: pointer;
  opacity: 0.8;
}

.ops-table {
  width: 100%;
  margin-top: 8px;
  border-collapse: collapse;
  font-size: 12px;
  table-layout: fixed;
}

.ops-table th,
.ops-table td {
  padding: 4px 6px;
  overflow-wrap: anywhere;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid rgba(128, 128, 128, 0.18);
}

.ops-table th {
  font-weight: 600;
  opacity: 0.65;
}

.ops-table th:first-child,
.ops-table td:first-child {
  width: 88px;
}

.ops-table th:last-child,
.ops-table td:last-child {
  width: 64px;
}

.ops-right {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ops-labels {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  opacity: 0.8;
}

.ops-quick-list {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ops-quick-link {
  font-size: 13px;
  color: #2080f0;
  text-decoration: none;
}

.ops-quick-link:hover {
  text-decoration: underline;
}
</style>
