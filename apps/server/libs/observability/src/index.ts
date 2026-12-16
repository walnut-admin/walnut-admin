export {
  AUTH_EVENT_BUS_DEFAULTS,
  resolveAuthEventBusChannel,
  resolveAuthEventBusConfig,
  resolveInstanceId,
  resolveSocketReconcileConfig,
} from './event-bus/event-bus.config'
export type { IAuthEventBusConfig, IAuthSocketReconcileConfig } from './event-bus/event-bus.config'
// ── R3-B1 跨实例事件总线 ────────────────────────────────────────────────────
export { AuthEventBusModule } from './event-bus/event-bus.module'
export { AuthEventBusService } from './event-bus/event-bus.service'
export {
  AUTH_BUS_DEDUPE_MAX_ENTRIES,
  AUTH_BUS_DEDUPE_TTL_MS,
  AUTH_BUS_ENVELOPE_VERSION,
  AUTH_BUS_EVENT_TYPES,
  AUTH_BUS_MAX_MESSAGE_BYTES,
  createAuthBusEnvelope,
  isAuthBusEventType,
  parseAuthBusEnvelope,
} from './event-bus/event-bus.types'
export type {
  AuthBusEventType,
  AuthBusParseFailure,
  AuthBusParseResult,
  IAppSettingChangedPayload,
  IAuthAuthzVersionBumpedPayload,
  IAuthBusEnvelope,
  IAuthBusPayloadMap,
  IAuthClientPolicyChangedPayload,
  IAuthOAuthSseReadyPayload,
  IAuthSessionRevokedPayload,
} from './event-bus/event-bus.types'
export {
  AuthMetricsService,
  normalizeAdmissionCode,
  normalizeAdmissionDecision,
  normalizeAdmissionReason,
  normalizeAdmissionStage,
  normalizeCleanupJob,
  normalizeClientType,
  normalizeEventBusPublishResult,
  normalizeEventBusReceiveResult,
  normalizeEventBusType,
  normalizeLoginMethod,
  normalizeMetricSource,
  normalizeMfaVerifyFactor,
  normalizePolicyCacheResult,
  normalizeRealm,
  normalizeSecurityErrorCode,
  normalizeSocketReconcileReason,
} from './metrics/auth.metrics'

export { collectAuthCleanupMetrics, readAuthCleanupMetricRecord } from './metrics/cleanup.metrics'
export type { IAuthCleanupMetricRecordSource } from './metrics/cleanup.metrics'
export {
  ALLOWED_AUTH_LABEL_NAMES,
  AUTH_ADMISSION_CODES,
  AUTH_ADMISSION_DECISIONS,
  AUTH_ADMISSION_REASONS,
  AUTH_ADMISSION_STAGES,
  AUTH_CLEANUP_JOBS,
  AUTH_EVENT_BUS_PUBLISH_RESULTS,
  AUTH_EVENT_BUS_RECEIVE_RESULTS,
  AUTH_METRIC_LABELS,
  AUTH_METRIC_NAMES,
  AUTH_MFA_VERIFY_FACTORS,
  AUTH_SECURITY_ERROR_CODES,
  AUTH_SOCKET_RECONCILE_REASONS,
  FORBIDDEN_AUTH_LABEL_NAMES,
} from './metrics/metrics.const'
export type {
  IAuthAdmissionCode,
  IAuthAdmissionDecision,
  IAuthAdmissionReason,
  IAuthAdmissionStage,
  IAuthCleanupJob,
  IAuthEventBusPublishResult,
  IAuthEventBusReceiveResult,
  IAuthEventBusType,
  IAuthMetricName,
  IAuthMetricSource,
  IAuthMfaVerifyFactor,
  IAuthPolicyCacheResult,
  IAuthSecurityErrorCode,
  IAuthSocketReconcileReason,
} from './metrics/metrics.const'
export { MetricsService } from './metrics/metrics.service'
export { ObservabilityModule } from './observability.module'
