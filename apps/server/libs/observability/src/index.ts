export {
  AUTH_EVENT_BUS_DEFAULTS,
  AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MAX,
  AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MIN,
  AUTH_SOCKET_RECONCILE_INTERVAL_MAX,
  AUTH_SOCKET_RECONCILE_INTERVAL_MIN,
  normalizePublishTimeoutMs,
  normalizeSocketReconcileIntervalMs,
  resolveAuthEventBusChannel,
  resolveAuthEventBusConfig,
  resolveInstanceId,
  resolveInstanceRole,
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
  IAuthPolicyChangedPayload,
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
  normalizePolicyRuntimeDecision,
  normalizePolicyRuntimeKeyLabel,
  normalizePolicyRuntimeMode,
  normalizePolicyRuntimeReason,
  normalizePolicyRuntimeVersion,
  normalizeRealm,
  normalizeSecurityErrorCode,
  normalizeSignReason,
  normalizeSignRequestResult,
  normalizeSignResponseResult,
  normalizeSignVersion,
  normalizeSocketReconcileReason,
  normalizeWorkerInstance,
  normalizeWorkerRole,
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
  AUTH_POLICY_RUNTIME_DECISION_LABELS,
  AUTH_POLICY_RUNTIME_KEY_LABELS,
  AUTH_POLICY_RUNTIME_REASON_LABELS,
  AUTH_SECURITY_ERROR_CODES,
  AUTH_SIGN_REASONS,
  AUTH_SIGN_REQUEST_RESULTS,
  AUTH_SIGN_RESPONSE_RESULTS,
  AUTH_SIGN_VERSIONS,
  AUTH_SOCKET_RECONCILE_REASONS,
  AUTH_WORKER_ROLES,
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
  IAuthPolicyRuntimeDecisionLabel,
  IAuthPolicyRuntimeKeyLabel,
  IAuthPolicyRuntimeReasonLabel,
  IAuthSecurityErrorCode,
  IAuthSignReason,
  IAuthSignRequestResult,
  IAuthSignResponseResult,
  IAuthSignVersion,
  IAuthSocketReconcileReason,
  IAuthWorkerRole,
} from './metrics/metrics.const'
export { MetricsService } from './metrics/metrics.service'
export { AUTH_ACTIVE_SESSIONS_SQL, collectAuthSessionMetrics } from './metrics/session.metrics'
export type {
  IAuthActiveSessionMetricRow,
  IAuthActiveSessionMetricSource,
} from './metrics/session.metrics'
export {
  collectAuthWorkerHeartbeatMetrics,
  WORKER_HEARTBEAT_SCAN_COUNT,
} from './metrics/worker-heartbeat.metrics'
export type {
  IAuthWorkerHeartbeatMetricRow,
  IAuthWorkerHeartbeatMetricSource,
} from './metrics/worker-heartbeat.metrics'
export { ObservabilityModule } from './observability.module'
