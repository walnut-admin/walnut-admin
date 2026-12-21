import type { ApiPath, components } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * 运维总览（只读）API —— 对应 server `GET /app/monitor/ops/overview`。
 *
 * 响应类型直接消费 openapi 生成物 `@walnut/api-types`（`AppMonitorOpsOverviewDTO`）：
 * 字段白名单真源是 server `ops.types.ts` → DTO → openapi.json → schema.d.ts（lead 统一生成）。
 * `MONITOR_OPS_SIGNAL_KEYS` 仅用于前端固定展示顺序，与 server `MONITOR_OPS_SIGNAL_KEYS` 同序同集。
 */

/** 与 server `MONITOR_OPS_SIGNAL_KEYS` 同序同集（10 项固定白名单） */
export const MONITOR_OPS_SIGNAL_KEYS = [
  'signRequests',
  'signResponses',
  'sessionKeyEvents',
  'loginAttempts',
  'mfaVerify',
  'securityErrors',
  'sessionsActive',
  'eventBusUp',
  'cleanupConsecutiveFailures',
  'workerHeartbeat',
] as const

export type MonitorOpsSignalKey = (typeof MONITOR_OPS_SIGNAL_KEYS)[number]
export type MonitorOpsOverview = components['schemas']['AppMonitorOpsOverviewDTO']
export type MonitorOpsSignals = MonitorOpsOverview['signals']
export type MonitorOpsMetricRow = components['schemas']['AppMonitorOpsMetricRowDTO']

/**
 * 读取运维总览（只读 GET；无 query / body）。
 * 服务端已做 admin realm + root/developer + VisitorDeny + app:monitor:server:system 权限门，
 * 10s 内存缓存 + 单飞；响应带 `Cache-Control: no-store`。前端轮询间隔见
 * `views/app/monitor/server/src/OpsOverview/ops-overview.ts` 的 `MONITOR_OPS_POLL_INTERVAL_MS`。
 */
export function monitorOpsOverviewAPI() {
  return getAppAxios().get<MonitorOpsOverview>({
    url: AppRoutes.MONITOR_OPS_OVERVIEW satisfies ApiPath,
  })
}
