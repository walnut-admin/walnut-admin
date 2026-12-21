import type { MonitorOpsSignalKey } from '@/api/app/monitor/ops'

/**
 * 运维总览的 i18n key + 中英 fallback（唯一 fallback 数据源）。
 *
 * 正常运行时优先读服务端 `sys_locale` 同名 key；本轮不改 seed（零 seed 版 MVP），
 * key 尚未入库时用 `useAppFallbackI18n().tr(...)` 展示可读的中英兜底，避免界面裸露 key。
 * 未来把同名 key 补进 `sys_locale` 后自动切换为库内文案（与 policy-center / self-service 同款）。
 */
export const OPS_OVERVIEW_TEXTS = {
  title: ['app.monitor.ops.title', '运维总览', 'Operations Overview'],
  subtitle: [
    'app.monitor.ops.subtitle',
    '当前实例的只读健康与认证信号（进程内指标）',
    'Read-only health and auth signals for this instance (in-process metrics)',
  ],
  badgeReadonly: ['app.monitor.ops.badge.readonly', '只读', 'Read-only'],
  refresh: ['app.monitor.ops.refresh', '刷新', 'Refresh'],
  loading: ['app.monitor.ops.loading', '正在读取运维数据…', 'Loading operations data…'],
  loadError: ['app.monitor.ops.loadError', '无法读取运维数据', 'Unable to load operations data'],
  loadErrorHint: [
    'app.monitor.ops.loadErrorHint',
    '请稍后重试；页面不会展示原始错误信息。',
    'Please try again later. Raw error details are never shown.',
  ],
  retry: ['app.monitor.ops.retry', '重试', 'Retry'],
  refreshError: [
    'app.monitor.ops.refreshError',
    '刷新失败，正在显示上一次成功读取的数据。',
    'Refresh failed; showing the last successful snapshot.',
  ],

  healthTitle: ['app.monitor.ops.health.title', '健康', 'Health'],
  healthOk: ['app.monitor.ops.health.ok', '正常', 'Healthy'],
  healthDegraded: ['app.monitor.ops.health.degraded', '降级', 'Degraded'],
  healthPg: ['app.monitor.ops.health.pg', 'PostgreSQL', 'PostgreSQL'],
  healthRedis: ['app.monitor.ops.health.redis', 'Redis', 'Redis'],
  statusUp: ['app.monitor.ops.health.up', '可用', 'Up'],
  statusDown: ['app.monitor.ops.health.down', '不可用', 'Down'],
  statusNever: ['app.monitor.ops.health.never', '从未', 'Never'],
  instanceLabel: ['app.monitor.ops.health.instance', '实例环境', 'Instance env'],
  nodeLabel: ['app.monitor.ops.health.node', 'Node 版本', 'Node version'],
  uptimeLabel: ['app.monitor.ops.health.uptime', '已运行', 'Uptime'],
  rssLabel: ['app.monitor.ops.health.rss', '常驻内存', 'Resident memory'],
  heapLabel: ['app.monitor.ops.health.heap', '堆内存', 'Heap'],
  loadLabel: ['app.monitor.ops.health.load', '1 分钟负载', '1m load'],
  generatedAtLabel: ['app.monitor.ops.health.generatedAt', '采样时间', 'Sampled at'],
  cachedNote: [
    'app.monitor.ops.health.cachedNote',
    '10 秒内存缓存 · 当前为缓存快照',
    '10s in-memory cache · cached snapshot',
  ],
  freshNote: [
    'app.monitor.ops.health.freshNote',
    '10 秒内存缓存 · 本次为新鲜聚合',
    '10s in-memory cache · fresh snapshot',
  ],

  signalsTitle: ['app.monitor.ops.signals.title', '认证信号', 'Auth Signals'],
  signalsEmpty: ['app.monitor.ops.signals.empty', '暂无指标', 'No metrics yet'],
  signalsInstanceNote: [
    'app.monitor.ops.signals.instanceNote',
    '仅当前实例进程内指标；多副本部署请逐实例查看。',
    'In-process metrics for this instance only; inspect each replica separately in multi-replica deployments.',
  ],
  signalsRows: ['app.monitor.ops.signals.rows', '{count} 条序列', '{count} series'],
  signalsDetailTitle: ['app.monitor.ops.signals.detail', '指标明细', 'Metric details'],
  signalsDetailTruncated: [
    'app.monitor.ops.signals.detailTruncated',
    '仅显示前 {count} 条明细',
    'Showing the first {count} rows only',
  ],
  signalsTruncated: [
    'app.monitor.ops.signals.truncated',
    '部分指标超过每项 50 行的上限，已截断。',
    'Some signals exceeded the 50-row limit and were truncated.',
  ],
  signalsColumnMetric: ['app.monitor.ops.signals.metric', '指标', 'Metric'],
  signalsColumnLabels: ['app.monitor.ops.signals.labels', '标签', 'Labels'],
  signalsColumnValue: ['app.monitor.ops.signals.value', '值', 'Value'],

  signalSignRequests: ['app.monitor.ops.signal.signRequests', '签名请求', 'Sign requests'],
  signalSignResponses: ['app.monitor.ops.signal.signResponses', '响应签名', 'Response signing'],
  signalSessionKeyEvents: [
    'app.monitor.ops.signal.sessionKeyEvents',
    '会话密钥事件',
    'Session key events',
  ],
  signalLoginAttempts: ['app.monitor.ops.signal.loginAttempts', '登录尝试', 'Login attempts'],
  signalMfaVerify: ['app.monitor.ops.signal.mfaVerify', 'MFA 校验', 'MFA verifications'],
  signalSecurityErrors: [
    'app.monitor.ops.signal.securityErrors',
    '安全拒绝',
    'Security rejections',
  ],
  signalSessionsActive: ['app.monitor.ops.signal.sessionsActive', '活跃会话', 'Active sessions'],
  signalEventBusUp: ['app.monitor.ops.signal.eventBusUp', '事件总线', 'Event bus'],
  signalCleanupConsecutiveFailures: [
    'app.monitor.ops.signal.cleanupConsecutiveFailures',
    '清理连续失败',
    'Cleanup consecutive failures',
  ],
  signalWorkerHeartbeat: [
    'app.monitor.ops.signal.workerHeartbeat',
    'Worker 心跳',
    'Worker heartbeat',
  ],

  quickTitle: ['app.monitor.ops.quick.title', '快捷入口', 'Quick Links'],
  quickLogger: ['app.monitor.ops.quick.logger', '应用日志', 'App logs'],
  quickLogAuth: ['app.monitor.ops.quick.logAuth', '登录日志', 'Auth logs'],
  quickLogOperate: ['app.monitor.ops.quick.logOperate', '操作日志', 'Operate logs'],
  quickCache: ['app.monitor.ops.quick.cache', '缓存监控', 'Cache monitor'],
  quickOnlineUsers: ['app.monitor.ops.quick.onlineUsers', '在线用户', 'Online users'],
  quickNote: [
    'app.monitor.ops.quick.note',
    '入口仅作导航，目标页按各自权限校验。',
    'Links are navigation only; each target checks its own permissions.',
  ],
} as const satisfies Record<string, readonly [string, string, string]>

export type OpsOverviewTextKey = keyof typeof OPS_OVERVIEW_TEXTS

/** 10 个固定信号的显示名 key（与 server `MONITOR_OPS_SIGNAL_KEYS` 同序） */
export const OPS_OVERVIEW_SIGNAL_TEXT_KEYS: Record<MonitorOpsSignalKey, OpsOverviewTextKey> = {
  signRequests: 'signalSignRequests',
  signResponses: 'signalSignResponses',
  sessionKeyEvents: 'signalSessionKeyEvents',
  loginAttempts: 'signalLoginAttempts',
  mfaVerify: 'signalMfaVerify',
  securityErrors: 'signalSecurityErrors',
  sessionsActive: 'signalSessionsActive',
  eventBusUp: 'signalEventBusUp',
  cleanupConsecutiveFailures: 'signalCleanupConsecutiveFailures',
  workerHeartbeat: 'signalWorkerHeartbeat',
}

export interface IMonitorOpsQuickLink {
  key: OpsOverviewTextKey
  /** 既有页面路由（目标页按各自权限校验；本页不新增菜单/路由） */
  to: string
}

/** 快捷入口：只导航，不复制目标页数据；路由与 sys_menu 一致 */
export const MONITOR_OPS_QUICK_LINKS: readonly IMonitorOpsQuickLink[] = [
  { key: 'quickLogger', to: '/app/logger' },
  { key: 'quickLogAuth', to: '/system/log/auth' },
  { key: 'quickLogOperate', to: '/system/log/operate' },
  { key: 'quickCache', to: '/app/monitor/cache' },
  { key: 'quickOnlineUsers', to: '/app/monitor/user' },
]
