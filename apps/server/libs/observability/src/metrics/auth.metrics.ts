import type { IAuthCleanupMetricRecord } from '@walnut-server/const/app/cleanup'
import type {
  IAuthEventBusPublishResult,
  IAuthEventBusReceiveResult,
  IAuthEventBusType,
  IAuthMetricSource,
  IAuthMfaVerifyFactor,
  IAuthPolicyCacheResult,
  IAuthSessionKeyEventAction,
  IAuthSessionKeyEventReason,
  IAuthSessionKeyEventResult,
  IAuthSignReason,
  IAuthSignRequestResult,
  IAuthSignResponseResult,
  IAuthSignVersion,
  IAuthSocketReconcileReason,
  IAuthWorkerRole,
} from './metrics.const'
import { Injectable } from '@nestjs/common'
import { Counter, Gauge, Histogram } from '@prometheus-io/client'
import {
  AUTH_CLEANUP_JOB_LIST,
  createEmptyAuthCleanupMetricRecord,
} from '@walnut-server/const/app/cleanup'
import {
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  WalnutAdminConstDecoratorLogAuthType,
} from '@walnut/contract'
import {
  AUTH_ADMISSION_CODES,
  AUTH_ADMISSION_DECISIONS,
  AUTH_ADMISSION_REASONS,
  AUTH_ADMISSION_STAGES,
  AUTH_CLEANUP_JOBS,
  AUTH_EVENT_BUS_PUBLISH_RESULTS,
  AUTH_EVENT_BUS_RECEIVE_RESULTS,
  AUTH_EVENT_BUS_TYPES,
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
  SESSION_KEY_EVENT_ACTIONS,
  SESSION_KEY_EVENT_REASONS,
  SESSION_KEY_EVENT_RESULTS,
} from './metrics.const'
import { MetricsService } from './metrics.service'

/** 未知 / 非法值的统一兜底桶（固定值，不会制造 cardinality 长尾） */
const UNKNOWN = 'unknown'

type IAuthAdmissionStage = (typeof AUTH_ADMISSION_STAGES)[number] | 'unknown'
type IAuthAdmissionDecision = (typeof AUTH_ADMISSION_DECISIONS)[number] | 'unknown'
type IAuthAdmissionReason = (typeof AUTH_ADMISSION_REASONS)[number] | 'unknown'
type IAuthAdmissionCode = (typeof AUTH_ADMISSION_CODES)[number] | 'unknown'

const LOGIN_METHODS = new Set<string>(Object.values(WalnutAdminConstDecoratorLogAuthType))
const MFA_VERIFY_FACTORS = new Set<string>(AUTH_MFA_VERIFY_FACTORS)
const SECURITY_ERROR_CODES = new Set<string>(AUTH_SECURITY_ERROR_CODES)
const ADMISSION_STAGES = new Set<string>(AUTH_ADMISSION_STAGES)
const ADMISSION_DECISIONS = new Set<string>(AUTH_ADMISSION_DECISIONS)
const ADMISSION_REASONS = new Set<string>(AUTH_ADMISSION_REASONS)
const ADMISSION_CODES = new Set<string>(AUTH_ADMISSION_CODES)
const POLICY_RUNTIME_KEYS = new Set<string>(AUTH_POLICY_RUNTIME_KEY_LABELS)
const POLICY_RUNTIME_DECISIONS = new Set<string>(AUTH_POLICY_RUNTIME_DECISION_LABELS)
const POLICY_RUNTIME_REASONS = new Set<string>(AUTH_POLICY_RUNTIME_REASON_LABELS)

/** realm：只接受 contract 的两个账号域 */
export function normalizeRealm(value: string): string {
  return isWalnutAdminRealm(value) ? value : UNKNOWN
}

/** client_type：只接受 contract 的四个端（外加 unknown 兜底） */
export function normalizeClientType(value: string): string {
  return isWalnutAdminClientType(value) ? value : UNKNOWN
}

/** method：只接受 contract 的登录类型枚举 */
export function normalizeLoginMethod(value: string): string {
  return LOGIN_METHODS.has(value) ? value : UNKNOWN
}

/** MFA 因子：totp / webauthn / backup_code，非法值归一 unknown */
export function normalizeMfaVerifyFactor(value: string): IAuthMfaVerifyFactor {
  return MFA_VERIFY_FACTORS.has(value) ? (value as IAuthMfaVerifyFactor) : UNKNOWN
}

/** code：数字 / 字符串都归一为 40120-40124 的字符串标签 */
export function normalizeSecurityErrorCode(value: string | number): string {
  const code = String(value)
  return SECURITY_ERROR_CODES.has(code) ? code : UNKNOWN
}

/** scope / source：http 与 ws 两种入口 */
export function normalizeMetricSource(value: string): string {
  return value === 'http' || value === 'ws' ? value : UNKNOWN
}

/** policy 缓存结果：hit / miss / error */
export function normalizePolicyCacheResult(value: string): string {
  return value === 'hit' || value === 'miss' || value === 'error' ? value : UNKNOWN
}

/** Policy Center 运行期策略键：只接受登记的非安全运行期族 */
export function normalizePolicyRuntimeKeyLabel(value: string): string {
  return POLICY_RUNTIME_KEYS.has(value) ? value : UNKNOWN
}

/** Policy Center 运行期版本：非负整数转字符串 */
export function normalizePolicyRuntimeVersion(value: number | string): string {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(numeric) && numeric >= 0 && numeric <= 1_000_000_000
    ? String(numeric)
    : UNKNOWN
}

/** Policy Center 运行期模式：仅 enforce / observe */
export function normalizePolicyRuntimeMode(value: string): string {
  return value === 'enforce' || value === 'observe' ? value : UNKNOWN
}

/** Policy Center 运行期决策：固定枚举 */
export function normalizePolicyRuntimeDecision(value: string): string {
  return POLICY_RUNTIME_DECISIONS.has(value) ? value : UNKNOWN
}

/** Policy Center 运行期原因：固定枚举 */
export function normalizePolicyRuntimeReason(value: string): string {
  return POLICY_RUNTIME_REASONS.has(value) ? value : UNKNOWN
}

/** 准入阶段：entry / access */
export function normalizeAdmissionStage(value: string): IAuthAdmissionStage {
  return ADMISSION_STAGES.has(value) ? (value as IAuthAdmissionStage) : UNKNOWN
}

/** 准入结论：allow / would_deny（observe）/ deny（K2 entry enforce） */
export function normalizeAdmissionDecision(value: string): IAuthAdmissionDecision {
  return ADMISSION_DECISIONS.has(value) ? (value as IAuthAdmissionDecision) : UNKNOWN
}

/** 准入原因：固定枚举（AuthPolicyService 与 RealmGuard 共用同一份词表） */
export function normalizeAdmissionReason(value: string): IAuthAdmissionReason {
  return ADMISSION_REASONS.has(value) ? (value as IAuthAdmissionReason) : UNKNOWN
}

/** 准入拒绝码：40099 / 40101 / 40121 / 40122 */
export function normalizeAdmissionCode(value: string | number): IAuthAdmissionCode {
  const code = String(value)
  return ADMISSION_CODES.has(code) ? (code as IAuthAdmissionCode) : UNKNOWN
}

const CLEANUP_JOBS = new Set<string>(AUTH_CLEANUP_JOBS)

/** 清理任务名：只接受固定任务集，非法值归一 `unknown` */
export function normalizeCleanupJob(value: string): string {
  return CLEANUP_JOBS.has(value) ? value : UNKNOWN
}

const EVENT_BUS_TYPES = new Set<string>(AUTH_EVENT_BUS_TYPES)
const EVENT_BUS_PUBLISH_RESULTS = new Set<string>(AUTH_EVENT_BUS_PUBLISH_RESULTS)
const EVENT_BUS_RECEIVE_RESULTS = new Set<string>(AUTH_EVENT_BUS_RECEIVE_RESULTS)
const SOCKET_RECONCILE_REASONS = new Set<string>(AUTH_SOCKET_RECONCILE_REASONS)
const WORKER_ROLES = new Set<string>(AUTH_WORKER_ROLES)
const SIGN_VERSIONS = new Set<string>(AUTH_SIGN_VERSIONS)
const SIGN_REQUEST_RESULTS = new Set<string>(AUTH_SIGN_REQUEST_RESULTS)
const SIGN_REASONS = new Set<string>(AUTH_SIGN_REASONS)
const SIGN_RESPONSE_RESULTS = new Set<string>(AUTH_SIGN_RESPONSE_RESULTS)
const SESSION_KEY_ACTIONS = new Set<string>(SESSION_KEY_EVENT_ACTIONS)
const SESSION_KEY_RESULTS = new Set<string>(SESSION_KEY_EVENT_RESULTS)
const SESSION_KEY_REASONS = new Set<string>(SESSION_KEY_EVENT_REASONS)

/** Sign 版本：只接受 1 / 2；缺省、未知版本归 unknown */
export function normalizeSignVersion(value: string): IAuthSignVersion {
  return SIGN_VERSIONS.has(value) ? (value as IAuthSignVersion) : UNKNOWN
}

/** Sign 终局：success / rejected；其它值按 rejected fail-closed 归一 */
export function normalizeSignRequestResult(value: string): IAuthSignRequestResult {
  return SIGN_REQUEST_RESULTS.has(value) ? (value as IAuthSignRequestResult) : 'rejected'
}

/** Sign 拒绝原因：受控枚举；不记 path / raw / 签名 / 密钥 */
export function normalizeSignReason(value: string): IAuthSignReason {
  return SIGN_REASONS.has(value) ? (value as IAuthSignReason) : UNKNOWN
}

/** 响应签名结果：signed / skipped / error */
export function normalizeSignResponseResult(value: string): IAuthSignResponseResult {
  return SIGN_RESPONSE_RESULTS.has(value) ? (value as IAuthSignResponseResult) : 'error'
}

/** 会话 P-256 生命周期 action：challenge / register / rotate / revoke；非法归 unknown */
export function normalizeSessionKeyEventAction(value: string): IAuthSessionKeyEventAction {
  return SESSION_KEY_ACTIONS.has(value) ? (value as IAuthSessionKeyEventAction) : UNKNOWN
}

/** 会话 P-256 生命周期 result：success / failure；其它值按 failure 归一 */
export function normalizeSessionKeyEventResult(value: string): IAuthSessionKeyEventResult {
  return SESSION_KEY_RESULTS.has(value) ? (value as IAuthSessionKeyEventResult) : 'failure'
}

/** 会话 P-256 生命周期原因：受控枚举；不记 sid / kid / SPKI */
export function normalizeSessionKeyEventReason(value: string): IAuthSessionKeyEventReason {
  return SESSION_KEY_REASONS.has(value) ? (value as IAuthSessionKeyEventReason) : UNKNOWN
}

/** worker 心跳 role：只接受固定枚举，非法值归一 unknown */
export function normalizeWorkerRole(value: string): IAuthWorkerRole {
  return WORKER_ROLES.has(value) ? (value as IAuthWorkerRole) : UNKNOWN
}

/** worker 实例标识：受限长度/字符集，避免异常环境变量把标签打爆 */
export function normalizeWorkerInstance(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (trimmed === '' || trimmed.length > 128 || !/^[\w.:-]+$/.test(trimmed)) {
    return UNKNOWN
  }
  return trimmed
}

/** 总线事件类型：只接受信封枚举，非法值归一 `unknown` */
export function normalizeEventBusType(value: string): IAuthEventBusType {
  return EVENT_BUS_TYPES.has(value) ? (value as IAuthEventBusType) : UNKNOWN
}

/** 发布结果：ok / failure / timeout */
export function normalizeEventBusPublishResult(value: string): IAuthEventBusPublishResult {
  return EVENT_BUS_PUBLISH_RESULTS.has(value) ? (value as IAuthEventBusPublishResult) : 'failure'
}

/** 接收结果：ok / self / duplicate / unknown / invalid */
export function normalizeEventBusReceiveResult(value: string): IAuthEventBusReceiveResult {
  return EVENT_BUS_RECEIVE_RESULTS.has(value) ? (value as IAuthEventBusReceiveResult) : 'invalid'
}

/** reconcile 原因：session_missing / av_stale / error */
export function normalizeSocketReconcileReason(
  value: string,
): IAuthSocketReconcileReason | 'unknown' {
  return SOCKET_RECONCILE_REASONS.has(value) ? (value as IAuthSocketReconcileReason) : UNKNOWN
}

type LoginLabel = 'method' | 'realm' | 'client_type' | 'result'
type MfaVerifyLabel = 'realm' | 'client_type' | 'factor' | 'result'
type SecurityErrorLabel = 'code' | 'scope'
type RtReuseLabel = 'client_type'
type MismatchLabel = 'source'
type PolicyCacheLabel = 'result'
type PolicyRuntimeLabel = 'policy_key' | 'version' | 'mode' | 'decision' | 'reason'
type ActiveSessionsLabel = 'realm' | 'client_type'
type AdmissionObserveLabel = 'stage' | 'reason' | 'decision'
type AdmissionWouldDenyLabel = 'code'
type ContextMissingLabel = 'stage'
type EventBusPublishLabel = 'type' | 'result'
type EventBusReceiveLabel = 'type' | 'result'
type EventBusLagLabel = 'type'
type SocketReconcileLabel = 'reason'
type WorkerHeartbeatLabel = 'worker_instance' | 'role'
type SignRequestLabel = 'version' | 'client_type' | 'result' | 'reason'
type SignResponseLabel = 'result'
type SessionKeyEventLabel = 'action' | 'result' | 'reason'

/**
 * Auth 业务指标（R3-B0）。
 *
 * 所有计数方法先做标签值归一：非法 / 未知值落到 `unknown` 固定桶，绝不把 userId、
 * jti、deviceId、IP、原始路由或用户输入带进 Prometheus。命名 / 标签集合的真源是
 * `metrics.const.ts`。与 R1-B1 的 `[AuthMetrics]` 日志计数不双计：4012x 的
 * Prometheus 计数在 `validateAccessPayload` / refresh 链的抛出点，异常过滤器只保留日志行。
 */
@Injectable()
export class AuthMetricsService {
  private readonly signRequests: Counter<SignRequestLabel>
  private readonly signResponses: Counter<SignResponseLabel>
  private readonly sessionKeyEvents: Counter<SessionKeyEventLabel>
  private readonly loginAttempts: Counter<LoginLabel>
  private readonly mfaVerify: Counter<MfaVerifyLabel>
  private readonly securityErrors: Counter<SecurityErrorLabel>
  private readonly rtReuse: Counter<RtReuseLabel>
  private readonly authzVersionMismatch: Counter<MismatchLabel>
  private readonly policyCache: Counter<PolicyCacheLabel>
  private readonly policyRuntimeDecisions: Counter<PolicyRuntimeLabel>
  private readonly admissionObserve: Counter<AdmissionObserveLabel>
  private readonly admissionWouldDeny: Counter<AdmissionWouldDenyLabel>
  private readonly contextMissing: Counter<ContextMissingLabel>
  private readonly sessionsActive: Gauge<ActiveSessionsLabel>
  private readonly cleanupLastSuccess: Gauge<'cleanup_job'>
  private readonly cleanupLastDeleted: Gauge<'cleanup_job'>
  private readonly cleanupLastDuration: Gauge<'cleanup_job'>
  private readonly cleanupConsecutiveFailures: Gauge<'cleanup_job'>
  private readonly cleanupDryRun: Gauge<'cleanup_job'>
  private readonly eventBusUp: Gauge<string>
  private readonly eventBusPublish: Counter<EventBusPublishLabel>
  private readonly eventBusReceive: Counter<EventBusReceiveLabel>
  private readonly eventBusLag: Histogram<EventBusLagLabel>
  private readonly eventBusReconnects: Counter<string>
  private readonly socketReconcile: Counter<SocketReconcileLabel>
  private readonly socketReconcileLastSuccess: Gauge<string>
  private readonly workerHeartbeat: Gauge<WorkerHeartbeatLabel>

  constructor(private readonly metrics: MetricsService) {
    this.signRequests = new Counter({
      name: AUTH_METRIC_NAMES.signRequests,
      help: 'Sign requests by version, client type, result and controlled rejection reason',
      labelNames: [...AUTH_METRIC_LABELS.signRequests] as SignRequestLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.signResponses = new Counter({
      name: AUTH_METRIC_NAMES.signResponses,
      help: 'High-value response signing outcomes (signed / skipped / error)',
      labelNames: [...AUTH_METRIC_LABELS.signResponses] as SignResponseLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.sessionKeyEvents = new Counter({
      name: AUTH_METRIC_NAMES.sessionKeyEvents,
      help: 'Session P-256 key lifecycle events (challenge / register / rotate / revoke) by controlled result and reason',
      labelNames: [...AUTH_METRIC_LABELS.sessionKeyEvents] as SessionKeyEventLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.loginAttempts = new Counter({
      name: AUTH_METRIC_NAMES.loginAttempts,
      help: 'Authentication attempts (success / failure) by login method, realm and client type',
      labelNames: [...AUTH_METRIC_LABELS.loginAttempts] as LoginLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.mfaVerify = new Counter({
      name: AUTH_METRIC_NAMES.mfaVerify,
      help: 'MFA second-factor verifications (success / failure) by realm, client type and factor',
      labelNames: [...AUTH_METRIC_LABELS.mfaVerify] as MfaVerifyLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.securityErrors = new Counter({
      name: AUTH_METRIC_NAMES.securityErrors,
      help: 'Controlled auth rejections (40120-40124) by response code and entry scope',
      labelNames: [...AUTH_METRIC_LABELS.securityErrors] as SecurityErrorLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.rtReuse = new Counter({
      name: AUTH_METRIC_NAMES.rtReuse,
      help: 'Refresh-token reuse detections outside the configured grace window',
      labelNames: [...AUTH_METRIC_LABELS.rtReuse] as RtReuseLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.authzVersionMismatch = new Counter({
      name: AUTH_METRIC_NAMES.authzVersionMismatch,
      help: 'Access-token authz version mismatches (av stale) by entry source',
      labelNames: [...AUTH_METRIC_LABELS.authzVersionMismatch] as MismatchLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.policyCache = new Counter({
      name: AUTH_METRIC_NAMES.policyCache,
      help: 'Client policy cache lookups by result (hit / miss / error)',
      labelNames: [...AUTH_METRIC_LABELS.policyCache] as PolicyCacheLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.policyRuntimeDecisions = new Counter({
      name: AUTH_METRIC_NAMES.policyRuntimeDecisions,
      help: 'Policy Center runtime decisions (applied / would_apply / would_deny / fallback) by policy key, version, mode, decision and reason',
      labelNames: [...AUTH_METRIC_LABELS.policyRuntimeDecisions] as PolicyRuntimeLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.admissionObserve = new Counter({
      name: AUTH_METRIC_NAMES.admissionObserve,
      help: 'Admission decisions (allow / would_deny / deny) by stage and controlled reason',
      labelNames: [...AUTH_METRIC_LABELS.admissionObserve] as AdmissionObserveLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.admissionWouldDeny = new Counter({
      name: AUTH_METRIC_NAMES.admissionWouldDeny,
      help: 'K1 admission would-deny outcomes by controlled code (observe mode never rejects)',
      labelNames: [...AUTH_METRIC_LABELS.admissionWouldDeny] as AdmissionWouldDenyLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.contextMissing = new Counter({
      name: AUTH_METRIC_NAMES.contextMissing,
      help: 'Requests observed without an AuthContext or required realm facts',
      labelNames: [...AUTH_METRIC_LABELS.contextMissing] as ContextMissingLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.sessionsActive = new Gauge({
      name: AUTH_METRIC_NAMES.sessionsActive,
      help: 'Active refresh sessions (revoked=false AND expired_at > now())',
      labelNames: [...AUTH_METRIC_LABELS.sessionsActive] as ActiveSessionsLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.cleanupLastSuccess = new Gauge({
      name: AUTH_METRIC_NAMES.cleanupLastSuccessTimestamp,
      help: 'Last successful cleanup run timestamp (seconds since epoch; 0 = never)',
      labelNames: [...AUTH_METRIC_LABELS.cleanupLastSuccessTimestamp] as ['cleanup_job'],
      registers: [this.metrics.getRegistry()],
    })

    this.cleanupLastDeleted = new Gauge({
      name: AUTH_METRIC_NAMES.cleanupLastDeleted,
      help: 'Rows deleted or discovered by the last cleanup run',
      labelNames: [...AUTH_METRIC_LABELS.cleanupLastDeleted] as ['cleanup_job'],
      registers: [this.metrics.getRegistry()],
    })

    this.cleanupLastDuration = new Gauge({
      name: AUTH_METRIC_NAMES.cleanupLastDuration,
      help: 'Duration of the last cleanup run (seconds)',
      labelNames: [...AUTH_METRIC_LABELS.cleanupLastDuration] as ['cleanup_job'],
      registers: [this.metrics.getRegistry()],
    })

    this.cleanupConsecutiveFailures = new Gauge({
      name: AUTH_METRIC_NAMES.cleanupConsecutiveFailures,
      help: 'Consecutive cleanup failures (reset to 0 on success)',
      labelNames: [...AUTH_METRIC_LABELS.cleanupConsecutiveFailures] as ['cleanup_job'],
      registers: [this.metrics.getRegistry()],
    })

    this.cleanupDryRun = new Gauge({
      name: AUTH_METRIC_NAMES.cleanupDryRun,
      help: '1 when the last cleanup run only reported and deleted nothing',
      labelNames: [...AUTH_METRIC_LABELS.cleanupDryRun] as ['cleanup_job'],
      registers: [this.metrics.getRegistry()],
    })

    this.eventBusUp = new Gauge({
      name: AUTH_METRIC_NAMES.eventBusUp,
      help: 'Cross-instance auth event bus subscriber state (1 = up, 0 = down)',
      labelNames: [...AUTH_METRIC_LABELS.eventBusUp],
      registers: [this.metrics.getRegistry()],
    })

    this.eventBusPublish = new Counter({
      name: AUTH_METRIC_NAMES.eventBusPublish,
      help: 'Auth event bus publishes by type and result (ok / failure / timeout)',
      labelNames: [...AUTH_METRIC_LABELS.eventBusPublish] as EventBusPublishLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.eventBusReceive = new Counter({
      name: AUTH_METRIC_NAMES.eventBusReceive,
      help: 'Auth event bus receives by type and result (ok / self / duplicate / unknown / invalid)',
      labelNames: [...AUTH_METRIC_LABELS.eventBusReceive] as EventBusReceiveLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.eventBusLag = new Histogram({
      name: AUTH_METRIC_NAMES.eventBusLag,
      help: 'Auth event bus delivery lag in seconds (receive time minus envelope timestamp)',
      labelNames: [...AUTH_METRIC_LABELS.eventBusLag] as EventBusLagLabel[],
      buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 30],
      registers: [this.metrics.getRegistry()],
    })

    this.eventBusReconnects = new Counter({
      name: AUTH_METRIC_NAMES.eventBusReconnects,
      help: 'Auth event bus subscriber reconnects (ready after the first connection)',
      labelNames: [...AUTH_METRIC_LABELS.eventBusReconnects],
      registers: [this.metrics.getRegistry()],
    })

    this.socketReconcile = new Counter({
      name: AUTH_METRIC_NAMES.socketReconcile,
      help: 'Socket reconciliations by reason (session_missing / av_stale / error)',
      labelNames: [...AUTH_METRIC_LABELS.socketReconcile] as SocketReconcileLabel[],
      registers: [this.metrics.getRegistry()],
    })

    this.socketReconcileLastSuccess = new Gauge({
      name: AUTH_METRIC_NAMES.socketReconcileLastSuccess,
      help: 'Last successful socket reconcile timestamp (seconds since epoch; 0 = never)',
      labelNames: [...AUTH_METRIC_LABELS.socketReconcileLastSuccess],
      registers: [this.metrics.getRegistry()],
    })

    this.workerHeartbeat = new Gauge({
      name: AUTH_METRIC_NAMES.workerHeartbeat,
      help: 'Worker heartbeat timestamp (seconds since epoch; collected from Redis per-instance heartbeat keys)',
      labelNames: [...AUTH_METRIC_LABELS.workerHeartbeat] as WorkerHeartbeatLabel[],
      registers: [this.metrics.getRegistry()],
    })

    // 初始状态：总线尚未连接 → 0；reconcile 尚未跑 → 0。
    // 预置 0 值让 Prometheus 在第一次 scrape 就能看到 series（告警不会因缺失而静默）。
    this.eventBusUp.set(0)
    this.socketReconcileLastSuccess.set(0)

    // 给固定任务集预置 0 值：Prometheus 抓取前就能看到完整 job 维度，
    // 「从未成功」也会以 last_success=0 暴露，而不是整个 series 缺失导致告警静默。
    for (const job of AUTH_CLEANUP_JOB_LIST) {
      this.setCleanupState(job, createEmptyAuthCleanupMetricRecord())
    }
  }

  /** Sign 请求终局：版本 / 端 / 成功或拒绝 / 受控原因（v1 sunset 与灰度观察） */
  recordSignRequest(input: {
    version: string
    clientType: string
    result: string
    reason: string
  }): void {
    this.signRequests.inc({
      version: normalizeSignVersion(input.version),
      client_type: normalizeClientType(input.clientType),
      result: normalizeSignRequestResult(input.result),
      reason: normalizeSignReason(input.reason),
    })
  }

  /** 高价值响应签名结果（signed / skipped / error）；不记 path / body / 签名 */
  recordSignResponse(result: string): void {
    this.signResponses.inc({ result: normalizeSignResponseResult(result) })
  }

  /** 会话 P-256 生命周期终局：action / result / 受控 reason（不含 sid / kid / userId） */
  recordSessionKeyEvent(input: {
    action: string
    result: string
    reason: string
  }): void {
    this.sessionKeyEvents.inc({
      action: normalizeSessionKeyEventAction(input.action),
      result: normalizeSessionKeyEventResult(input.result),
      reason: normalizeSessionKeyEventReason(input.reason),
    })
  }

  /** 登录尝试：成功 / 失败都必计（`recordAuth` 是统一入口） */
  recordLoginAttempt(input: {
    method: string
    realm: string
    clientType: string
    success: boolean
  }): void {
    this.loginAttempts.inc({
      method: normalizeLoginMethod(input.method),
      realm: normalizeRealm(input.realm),
      client_type: normalizeClientType(input.clientType),
      result: input.success ? 'success' : 'failure',
    })
  }

  /**
   * MFA 第二因子校验：成功 / 失败都必计。
   * realm / client_type / factor 都走受控枚举；非法值归一 unknown。
   */
  recordMfaVerify(input: {
    realm: string
    clientType: string
    factor: string
    success: boolean
  }): void {
    this.mfaVerify.inc({
      realm: normalizeRealm(input.realm),
      client_type: normalizeClientType(input.clientType),
      factor: normalizeMfaVerifyFactor(input.factor),
      result: input.success ? 'success' : 'failure',
    })
  }

  /** 40120-40124：code 只接受受控枚举 */
  recordSecurityError(input: { code: string | number; scope: IAuthMetricSource }): void {
    this.securityErrors.inc({
      code: normalizeSecurityErrorCode(input.code),
      scope: normalizeMetricSource(input.scope),
    })
  }

  /** RT 重用（宽限期外） */
  recordRtReuse(input: { clientType: string }): void {
    this.rtReuse.inc({ client_type: normalizeClientType(input.clientType) })
  }

  /** authzVersion 失配（HTTP / WS 同一份内核，source 由调用方传） */
  recordAuthzVersionMismatch(input: { source: IAuthMetricSource }): void {
    this.authzVersionMismatch.inc({ source: normalizeMetricSource(input.source) })
  }

  /** 端级策略缓存读取结果 */
  recordPolicyCache(result: IAuthPolicyCacheResult): void {
    this.policyCache.inc({ result: normalizePolicyCacheResult(result) })
  }

  /** Policy Center 运行期决策（受控策略键 / 版本 / 模式 / 决策 / 原因；无 PII / 秘密） */
  recordPolicyRuntimeDecision(input: {
    key: string
    version: number
    mode: string
    decision: string
    reason: string
  }): void {
    this.policyRuntimeDecisions.inc({
      policy_key: normalizePolicyRuntimeKeyLabel(input.key),
      version: normalizePolicyRuntimeVersion(input.version),
      mode: normalizePolicyRuntimeMode(input.mode),
      decision: normalizePolicyRuntimeDecision(input.decision),
      reason: normalizePolicyRuntimeReason(input.reason),
    })
  }

  /** K1 准入 observe：每次 RealmGuard 观察一条（allow / would_deny） */
  recordAdmissionObserve(input: { stage: string; reason: string; decision: string }): void {
    this.admissionObserve.inc({
      stage: normalizeAdmissionStage(input.stage),
      reason: normalizeAdmissionReason(input.reason),
      decision: normalizeAdmissionDecision(input.decision),
    })
  }

  /** K1 准入 would_deny（observe 专用；code 只接受受控枚举） */
  recordAdmissionWouldDeny(input: { code: string | number }): void {
    this.admissionWouldDeny.inc({ code: normalizeAdmissionCode(input.code) })
  }

  /** 上下文缺失（middleware 未注册 / subject 无 realmFacts）；stage 为 entry / access */
  recordContextMissing(input: { stage: string }): void {
    this.contextMissing.inc({ stage: normalizeAdmissionStage(input.stage) })
  }

  /**
   * 活跃会话（scrape-time 从 PG 现役 RT 行全局聚合；所有实例读到同一份全局值，
   * 多副本聚合时取 `max by (job)` 而不是 sum，避免按副本数翻倍）。
   */
  setActiveSessions(input: { realm: string; clientType: string }, value: number): void {
    this.sessionsActive.set(
      {
        realm: normalizeRealm(input.realm),
        client_type: normalizeClientType(input.clientType),
      },
      value,
    )
  }

  /** 清空活跃会话 Gauge 的全部标签组合（每次 scrape 前重置，消失的分组不能残留旧值） */
  resetActiveSessions(): void {
    this.sessionsActive.reset()
  }

  /**
   * 清理任务状态（R3-B2）：worker 写 Redis，api scrape 时读回后调用本方法。
   * 时间统一从毫秒转秒；`lastSuccessAt = null` 导出 0（从不成功 / 记录缺失），
   * 让告警 `time() - last_success > 2 * 周期` 能覆盖「从未跑过」。
   */
  setCleanupState(job: string, record: IAuthCleanupMetricRecord): void {
    const labels = { cleanup_job: normalizeCleanupJob(job) }

    this.cleanupLastSuccess.set(
      labels,
      record.lastSuccessAt === null ? 0 : record.lastSuccessAt / 1000,
    )
    this.cleanupLastDeleted.set(labels, record.lastDeleted)
    this.cleanupLastDuration.set(labels, record.lastDurationMs / 1000)
    this.cleanupConsecutiveFailures.set(labels, record.consecutiveFailures)
    this.cleanupDryRun.set(labels, record.dryRun ? 1 : 0)
  }

  /** 事件总线订阅连接状态（1/0；Redis 断线 / 关闭时由 service 置 0） */
  setEventBusUp(up: boolean): void {
    this.eventBusUp.set(up ? 1 : 0)
  }

  /** 发布结果：成功 / 失败 / 超时；type 只接受信封枚举 */
  recordEventBusPublish(input: { type: string; result: IAuthEventBusPublishResult }): void {
    this.eventBusPublish.inc({
      type: normalizeEventBusType(input.type),
      result: normalizeEventBusPublishResult(input.result),
    })
  }

  /** 接收结果：ok / self / duplicate / unknown / invalid */
  recordEventBusReceive(input: { type: string; result: IAuthEventBusReceiveResult }): void {
    this.eventBusReceive.inc({
      type: normalizeEventBusType(input.type),
      result: normalizeEventBusReceiveResult(input.result),
    })
  }

  /** 收到消息的 lag（秒；负值截 0，时钟偏差只影响这一条观测值） */
  observeEventBusLag(input: { type: string; seconds: number }): void {
    this.eventBusLag.observe(
      { type: normalizeEventBusType(input.type) },
      Math.max(0, input.seconds),
    )
  }

  /** 订阅连接重连成功（首次 ready 不算重连） */
  recordEventBusReconnect(): void {
    this.eventBusReconnects.inc()
  }

  /** socket reconcile 的分类计数（断开或读失败各记一条） */
  recordSocketReconcile(reason: string): void {
    this.socketReconcile.inc({ reason: normalizeSocketReconcileReason(reason) })
  }

  /** 最近一次 reconcile 成功时刻（秒） */
  setSocketReconcileLastSuccess(timestampSeconds: number): void {
    this.socketReconcileLastSuccess.set(timestampSeconds)
  }

  /** worker 心跳最近时刻（秒）；由 api scrape 时从 Redis 心跳键读回 */
  setWorkerHeartbeat(input: {
    workerInstance: string
    role: string
    timestampSeconds: number
  }): void {
    this.workerHeartbeat.set(
      {
        worker_instance: normalizeWorkerInstance(input.workerInstance),
        role: normalizeWorkerRole(input.role),
      },
      input.timestampSeconds,
    )
  }

  /** 清空 worker 心跳 Gauge（每次 scrape 重置；过期/消失的实例不残留旧值） */
  resetWorkerHeartbeats(): void {
    this.workerHeartbeat.reset()
  }
}
