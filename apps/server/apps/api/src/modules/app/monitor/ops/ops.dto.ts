import type { MonitorOpsSignalKey } from './ops.const'
import type {
  IMonitorOpsHealth,
  IMonitorOpsInstance,
  IMonitorOpsMetricRow,
  IMonitorOpsOverview,
  IMonitorOpsProcess,
  IMonitorOpsSignals,
  MonitorOpsDependencyStatus,
  MonitorOpsHealthStatus,
} from './ops.types'
import { ApiProperty } from '@nestjs/swagger'

/**
 * 运维总览的 Swagger 形状（仅文档化：wire 字段由 `AppMonitorOpsService` 显式白名单投影，
 * controller 用 loose serializer 原样返回）。字段与 `ops.types.ts` 的接口逐项对应；
 * `implements` 让两边漂移在类型检查期直接报错。
 */

export class AppMonitorOpsMetricRowDTO implements IMonitorOpsMetricRow {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'controlled metric labels only (names from AUTH_METRIC_LABELS; values are server-normalized enums)',
  })
  labels: Record<string, string>

  @ApiProperty({ type: Number, description: 'rounded finite metric value' })
  value: number
}

export class AppMonitorOpsInstanceDTO implements IMonitorOpsInstance {
  @ApiProperty({
    type: String,
    description: 'normalized runtime env name (development / production / stage / test / unknown)',
  })
  env: string

  @ApiProperty({ type: String, description: 'process.version' })
  node: string

  @ApiProperty({ type: Number, description: 'process uptime in seconds' })
  uptimeSec: number
}

export class AppMonitorOpsLatencyDTO {
  @ApiProperty({ type: Number, nullable: true, description: 'PostgreSQL probe latency in ms' })
  pg: number | null

  @ApiProperty({ type: Number, nullable: true, description: 'Redis probe latency in ms' })
  redis: number | null
}

export class AppMonitorOpsHealthDTO implements IMonitorOpsHealth {
  @ApiProperty({ type: String, enum: ['ok', 'degraded'], description: 'aggregate health status' })
  status: MonitorOpsHealthStatus

  @ApiProperty({ type: String, enum: ['up', 'down'], description: 'PostgreSQL probe status' })
  pg: MonitorOpsDependencyStatus

  @ApiProperty({ type: String, enum: ['up', 'down'], description: 'Redis probe status' })
  redis: MonitorOpsDependencyStatus

  @ApiProperty({ type: AppMonitorOpsLatencyDTO })
  latencyMs: AppMonitorOpsLatencyDTO
}

export class AppMonitorOpsProcessDTO implements IMonitorOpsProcess {
  @ApiProperty({ type: Number, description: 'resident set size in bytes' })
  rssBytes: number

  @ApiProperty({ type: Number, description: 'heap used in bytes' })
  heapUsedBytes: number

  @ApiProperty({ type: Number, description: 'heap total in bytes' })
  heapTotalBytes: number

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '1 minute load average (null when unavailable)',
  })
  loadAvg1m: number | null
}

export class AppMonitorOpsSignalsDTO implements IMonitorOpsSignals {
  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Sign requests by version / client_type / result / controlled reason',
  })
  signRequests: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'High-value response signing outcomes (signed / skipped / error)',
  })
  signResponses: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Session P-256 key lifecycle events (action / result / reason)',
  })
  sessionKeyEvents: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Login attempts (method / realm / client_type / result)',
  })
  loginAttempts: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'MFA verifications (realm / client_type / factor / result)',
  })
  mfaVerify: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Controlled 40120-40124 security rejections (code / scope)',
  })
  securityErrors: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Active sessions gauge (realm / client_type)',
  })
  sessionsActive: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Cross-instance event bus subscription state (1 = up / 0 = down)',
  })
  eventBusUp: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description: 'Cleanup job consecutive failures (cleanup_job)',
  })
  cleanupConsecutiveFailures: AppMonitorOpsMetricRowDTO[]

  @ApiProperty({
    type: [AppMonitorOpsMetricRowDTO],
    description:
      'Latest worker heartbeat timestamp seconds, aggregated by controlled role (worker_instance is never exposed)',
  })
  workerHeartbeat: AppMonitorOpsMetricRowDTO[]
}

export class AppMonitorOpsOverviewDTO implements IMonitorOpsOverview {
  @ApiProperty({ type: String, description: 'snapshot generation time (ISO 8601)' })
  generatedAt: string

  @ApiProperty({ type: String, description: 'snapshot cache expiry time (ISO 8601)' })
  cachedUntil: string

  @ApiProperty({
    type: Boolean,
    description: 'true when this response was served from the 10s in-memory cache',
  })
  cached: boolean

  @ApiProperty({ type: AppMonitorOpsInstanceDTO })
  instance: AppMonitorOpsInstanceDTO

  @ApiProperty({ type: AppMonitorOpsHealthDTO })
  health: AppMonitorOpsHealthDTO

  @ApiProperty({ type: AppMonitorOpsProcessDTO })
  process: AppMonitorOpsProcessDTO

  @ApiProperty({ type: AppMonitorOpsSignalsDTO })
  signals: AppMonitorOpsSignalsDTO

  @ApiProperty({
    type: [String],
    description: 'signal keys that were truncated to the per-metric row limit',
  })
  truncatedSignals: MonitorOpsSignalKey[]
}
