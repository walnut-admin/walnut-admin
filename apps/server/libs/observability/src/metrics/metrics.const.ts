import type { IWalnutAdminConstAppCleanupJob } from '@walnut-server/const/app/cleanup'
import { AUTH_CLEANUP_JOB_LIST } from '@walnut-server/const/app/cleanup'
import {
  AUTH_POLICY_RUNTIME_DECISIONS,
  AUTH_POLICY_RUNTIME_KEYS,
  AUTH_POLICY_RUNTIME_REASONS,
} from '@walnut-server/const/app/policy-runtime'
import { AUTH_BUS_EVENT_TYPES } from '../event-bus/event-bus.types'

/**
 * Auth 指标名与标签白名单 —— R3-B0 的基数约束真源。
 *
 * 只有枚举 / 受控值可以进标签：realm、client_type、method、result、code、scope、source、
 * stage、decision、reason、cleanup_job、worker_instance、role、factor；`job` / `instance` 是
 * Prometheus 抓取侧保留标签，业务指标绝不能用 `job`（否则被抓取侧改写为 `exported_job`，
 * 告警与仪表盘选择器变成死查询）；禁止 userId / jti / sessionId / deviceId / IP / 邮箱 /
 * 手机号 / 原始 URL / 异常消息；每个指标显式声明标签集合，新增标签必须同时改本文件。
 * 指标名统一 `walnut_auth_`；默认进程指标由 `MetricsService` 用 `walnut_` 前缀注册。
 */

export const AUTH_METRIC_NAMES = {
  /** 现役会话数（Gauge；由 api 侧周期采集，见 observability 文档） */
  sessionsActive: 'walnut_auth_sessions_active',
  /**
   * Sign 请求终局（按版本 / 端 / 成功或拒绝 / 受控原因）：
   * 版本与成功/失败分布用于灰度和 v1 sunset 观察；原因不记 raw / path / 签名 / 密钥。
   */
  signRequests: 'walnut_auth_sign_requests_total',
  /** 高价值响应签名结果（signed / skipped / error），用于确认白名单响应确实被签 */
  signResponses: 'walnut_auth_sign_responses_total',
  /** 登录尝试（成功 / 失败统一入口：SysLogAuthSharedService.recordAuth） */
  loginAttempts: 'walnut_auth_login_attempts_total',
  /**
   * MFA 第二因子校验结果（成功 / 失败）：按 realm、client_type、factor 分桶。
   * 失败率 = failure / (success + failure)，供 30 天观察 runbook 使用。
   */
  mfaVerify: 'walnut_auth_mfa_verify_total',
  /** 40120-40124 受控拒绝 */
  securityErrors: 'walnut_auth_security_errors_total',
  /** RT 重用检测（宽限期外） */
  rtReuse: 'walnut_auth_rt_reuse_total',
  /** authzVersion 失配 */
  authzVersionMismatch: 'walnut_auth_authz_version_mismatch_total',
  /** 端级策略缓存读取结果 */
  policyCache: 'walnut_auth_policy_cache_total',
  /**
   * Policy Center 运行期决策（applied / would_apply / would_deny / default / fallback）：
   * 标签只接受受控策略键 / 模式 / 决策 / 原因；版本号归一为整数或 unknown。
   */
  policyRuntimeDecisions: 'walnut_auth_policy_runtime_decisions_total',
  /**
   * K1 准入 observe：每次 RealmGuard 观察都记一条（allow / would_deny），
   * `reason` 是受控原因枚举；observe 期**不改变请求结果**。
   */
  admissionObserve: 'walnut_auth_admission_observe_total',
  /** K1 准入 would_deny：observe 模式下「如果 enforce 会拒绝」的码计数 */
  admissionWouldDeny: 'walnut_auth_admission_would_deny_total',
  /** K1 上下文缺失（middleware 未注册 / realmFacts 未写入） */
  contextMissing: 'walnut_auth_context_missing_total',
  /** 清理任务最近成功时刻（秒；Redis 记录，api scrape 时读回） */
  cleanupLastSuccessTimestamp: 'walnut_auth_cleanup_last_success_timestamp_seconds',
  /** 清理任务最近一次删除 / 处理行数（只读任务为「发现数」） */
  cleanupLastDeleted: 'walnut_auth_cleanup_last_deleted',
  /** 清理任务最近一次耗时（秒） */
  cleanupLastDuration: 'walnut_auth_cleanup_last_duration_seconds',
  /** 清理任务连续失败次数（成功清零） */
  cleanupConsecutiveFailures: 'walnut_auth_cleanup_consecutive_failures',
  /** 1 = 只报告不删除 */
  cleanupDryRun: 'walnut_auth_cleanup_dry_run',
  /** 跨实例事件总线订阅连接状态：1 = up / 0 = down（reconcile 兜底生效中） */
  eventBusUp: 'walnut_auth_event_bus_up',
  /** 事件发布结果（ok / failure / timeout） */
  eventBusPublish: 'walnut_auth_event_bus_publish_total',
  /** 事件接收结果（ok / self / duplicate / unknown / invalid） */
  eventBusReceive: 'walnut_auth_event_bus_receive_total',
  /** 收到消息时 `now - at`（负值截 0；只用于时钟/延迟告警） */
  eventBusLag: 'walnut_auth_event_bus_lag_seconds',
  /** 订阅连接重连成功次数 */
  eventBusReconnects: 'walnut_auth_event_bus_reconnects_total',
  /** socket reconcile 断开 / 读失败原因（session_missing / av_stale / error） */
  socketReconcile: 'walnut_auth_socket_reconcile_total',
  /** 最近一次 reconcile 成功时刻（秒；0 = 从未成功） */
  socketReconcileLastSuccess: 'walnut_auth_socket_reconcile_last_success_timestamp_seconds',
  /** worker 存活心跳最近时刻（秒；api scrape 时从 Redis 心跳键读回） */
  workerHeartbeat: 'walnut_auth_worker_heartbeat_timestamp_seconds',
} as const

export type IAuthMetricName = (typeof AUTH_METRIC_NAMES)[keyof typeof AUTH_METRIC_NAMES]

/** 每项指标的标签集合（顺序即 wire 顺序；单测按此集合对账） */
export const AUTH_METRIC_LABELS: Readonly<
  Record<keyof typeof AUTH_METRIC_NAMES, readonly string[]>
> = {
  sessionsActive: ['realm', 'client_type'],
  signRequests: ['version', 'client_type', 'result', 'reason'],
  signResponses: ['result'],
  loginAttempts: ['method', 'realm', 'client_type', 'result'],
  mfaVerify: ['realm', 'client_type', 'factor', 'result'],
  securityErrors: ['code', 'scope'],
  rtReuse: ['client_type'],
  authzVersionMismatch: ['source'],
  policyCache: ['result'],
  policyRuntimeDecisions: ['policy_key', 'version', 'mode', 'decision', 'reason'],
  admissionObserve: ['stage', 'reason', 'decision'],
  admissionWouldDeny: ['code'],
  contextMissing: ['stage'],
  cleanupLastSuccessTimestamp: ['cleanup_job'],
  cleanupLastDeleted: ['cleanup_job'],
  cleanupLastDuration: ['cleanup_job'],
  cleanupConsecutiveFailures: ['cleanup_job'],
  cleanupDryRun: ['cleanup_job'],
  eventBusUp: [],
  eventBusPublish: ['type', 'result'],
  eventBusReceive: ['type', 'result'],
  eventBusLag: ['type'],
  eventBusReconnects: [],
  socketReconcile: ['reason'],
  socketReconcileLastSuccess: [],
  workerHeartbeat: ['worker_instance', 'role'],
}

/** 允许出现在 Auth 指标里的标签名（新增必须先扩这里 + 评审） */
export const ALLOWED_AUTH_LABEL_NAMES = [
  'realm',
  'client_type',
  'method',
  'factor',
  'result',
  'code',
  'scope',
  'source',
  'stage',
  'decision',
  'reason',
  'cleanup_job',
  'worker_instance',
  'role',
  'type',
  'policy_key',
  'version',
  'mode',
] as const

/**
 * 硬禁止的标签名。单测断言这些名字不出现在任何指标定义里；logger / 文档引用同一份清单。
 * 用多种写法覆盖 snake_case / camelCase，防止「换个命名就绕过去」。
 */
export const FORBIDDEN_AUTH_LABEL_NAMES = [
  'userId',
  'user_id',
  'jti',
  'sessionId',
  'session_id',
  'deviceId',
  'device_id',
  'ip',
  'remoteIp',
  'email',
  'phone',
  'path',
  'route',
  'url',
] as const

/** 40120-40124：只有这几个受控码能进 `code` 标签 */
export const AUTH_SECURITY_ERROR_CODES = ['40120', '40121', '40122', '40123', '40124'] as const

export type IAuthSecurityErrorCode = (typeof AUTH_SECURITY_ERROR_CODES)[number] | 'unknown'

export type IAuthMetricSource = 'http' | 'ws'

export type IAuthPolicyCacheResult = 'hit' | 'miss' | 'error'

/** Sign 指标受控值：版本只接受 1 / 2；非法/未知拒绝归 unknown。 */
export const AUTH_SIGN_VERSIONS = ['1', '2'] as const
export type IAuthSignVersion = (typeof AUTH_SIGN_VERSIONS)[number] | 'unknown'
export const AUTH_SIGN_REQUEST_RESULTS = ['success', 'rejected'] as const
export type IAuthSignRequestResult = (typeof AUTH_SIGN_REQUEST_RESULTS)[number]
export const AUTH_SIGN_REASONS = [
  'ok',
  'unsupported_version',
  'v2_disabled',
  'v1_rejected_required_v2_endpoint',
  'expired_or_time_window',
  'invalid_signature',
  'missing_signing_material',
  'unknown',
] as const
export type IAuthSignReason = (typeof AUTH_SIGN_REASONS)[number]
export const AUTH_SIGN_RESPONSE_RESULTS = ['signed', 'skipped', 'error'] as const
export type IAuthSignResponseResult = (typeof AUTH_SIGN_RESPONSE_RESULTS)[number]

/** Policy Center 运行期决策的受控标签值（非法值归一 unknown） */
export const AUTH_POLICY_RUNTIME_KEY_LABELS = AUTH_POLICY_RUNTIME_KEYS
export type IAuthPolicyRuntimeKeyLabel = (typeof AUTH_POLICY_RUNTIME_KEY_LABELS)[number] | 'unknown'
export const AUTH_POLICY_RUNTIME_DECISION_LABELS = AUTH_POLICY_RUNTIME_DECISIONS
export type IAuthPolicyRuntimeDecisionLabel =
  | (typeof AUTH_POLICY_RUNTIME_DECISION_LABELS)[number]
  | 'unknown'
export const AUTH_POLICY_RUNTIME_REASON_LABELS = AUTH_POLICY_RUNTIME_REASONS
export type IAuthPolicyRuntimeReasonLabel =
  | (typeof AUTH_POLICY_RUNTIME_REASON_LABELS)[number]
  | 'unknown'

/** MFA 第二因子因子类型白名单（非法值归一 unknown，绝不把用户输入带进标签） */
export const AUTH_MFA_VERIFY_FACTORS = ['totp', 'webauthn', 'backup_code'] as const
export type IAuthMfaVerifyFactor = (typeof AUTH_MFA_VERIFY_FACTORS)[number] | 'unknown'

/** K1 准入 observe 的受控标签值（只允许枚举；非法值归一为 unknown） */
export const AUTH_ADMISSION_STAGES = ['entry', 'access'] as const
export type IAuthAdmissionStage = (typeof AUTH_ADMISSION_STAGES)[number] | 'unknown'

/** `deny` 只出现在 K2 entry enforce（真实拒绝）；observe 永不产生 */
export const AUTH_ADMISSION_DECISIONS = ['allow', 'would_deny', 'deny'] as const
export type IAuthAdmissionDecision = (typeof AUTH_ADMISSION_DECISIONS)[number] | 'unknown'

export const AUTH_ADMISSION_REASONS = [
  'metadata_missing',
  'context_missing',
  'not_auth_flow',
  'declaration_invalid',
  'client_not_allowed',
  'realm_not_allowed',
  'policy_disabled',
  'policy_read_failed',
  'subject_missing',
  'realm_facts_missing',
  'realm_inconsistent',
  'allowed',
] as const
export type IAuthAdmissionReason = (typeof AUTH_ADMISSION_REASONS)[number] | 'unknown'

/** 准入决策码：40101/40121/40122 与 entry 的 40099；其余归一 unknown */
export const AUTH_ADMISSION_CODES = ['40099', '40101', '40121', '40122'] as const
export type IAuthAdmissionCode = (typeof AUTH_ADMISSION_CODES)[number] | 'unknown'

/**
 * 清理任务的 `cleanup_job` 标签白名单（固定值集，来自 const 的任务名）。
 * 不用 `job`：`job` 是 Prometheus 抓取侧保留标签，同名会冲突并被重命名为 `exported_job`。
 * 非法值归一 `unknown`，绝不把调用方拼接的字符串带进标签。
 */
export const AUTH_CLEANUP_JOBS = AUTH_CLEANUP_JOB_LIST
export type IAuthCleanupJob = IWalnutAdminConstAppCleanupJob | 'unknown'

/**
 * 事件总线的 `type` 标签白名单：与信封的 `AuthBusEventType` 同一份真源。
 * 非法值归一 `unknown`，绝不把 Redis 上收到的任意字符串带进标签。
 */
export const AUTH_EVENT_BUS_TYPES = AUTH_BUS_EVENT_TYPES
export type IAuthEventBusType = (typeof AUTH_EVENT_BUS_TYPES)[number] | 'unknown'

/** 发布结果：ok / failure（命令异常）/ timeout（超过 publish timeout） */
export const AUTH_EVENT_BUS_PUBLISH_RESULTS = ['ok', 'failure', 'timeout'] as const
export type IAuthEventBusPublishResult = (typeof AUTH_EVENT_BUS_PUBLISH_RESULTS)[number]

/** 接收结果：ok / self（本实例发布）/ duplicate / unknown（type）/ invalid（JSON / 信封） */
export const AUTH_EVENT_BUS_RECEIVE_RESULTS = [
  'ok',
  'self',
  'duplicate',
  'unknown',
  'invalid',
] as const
export type IAuthEventBusReceiveResult = (typeof AUTH_EVENT_BUS_RECEIVE_RESULTS)[number]

/** socket reconcile 断开 / 读失败原因（固定枚举） */
export const AUTH_SOCKET_RECONCILE_REASONS = ['session_missing', 'av_stale', 'error'] as const
export type IAuthSocketReconcileReason = (typeof AUTH_SOCKET_RECONCILE_REASONS)[number]

/** worker 心跳 role 标签白名单（与 resolveInstanceRole 同源） */
export const AUTH_WORKER_ROLES = ['api', 'worker', 'cli'] as const
export type IAuthWorkerRole = (typeof AUTH_WORKER_ROLES)[number] | 'unknown'

/** 运行时策略键：只接受登记的非安全运行期族，其余归 unknown */
export function normalizePolicyRuntimeKeyLabel(value: string): string {
  return (AUTH_POLICY_RUNTIME_KEY_LABELS as readonly string[]).includes(value) ? value : 'unknown'
}

/** 运行时策略版本：非负整数转字符串，其余归 unknown */
export function normalizePolicyRuntimeVersion(value: number | string): string {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(numeric) && numeric >= 0 && numeric <= 1_000_000_000
    ? String(numeric)
    : 'unknown'
}

/** 运行时模式：仅 enforce / observe */
export function normalizePolicyRuntimeMode(value: string): string {
  return value === 'enforce' || value === 'observe' ? value : 'unknown'
}

/** 运行时决策：固定枚举 */
export function normalizePolicyRuntimeDecision(value: string): string {
  return (AUTH_POLICY_RUNTIME_DECISION_LABELS as readonly string[]).includes(value)
    ? value
    : 'unknown'
}

/** 运行时原因：固定枚举 */
export function normalizePolicyRuntimeReason(value: string): string {
  return (AUTH_POLICY_RUNTIME_REASON_LABELS as readonly string[]).includes(value)
    ? value
    : 'unknown'
}
