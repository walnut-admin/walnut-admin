import type { IWalnutAdminConstAppCleanupJob } from '@walnut-server/const/app/cleanup'
import { AUTH_CLEANUP_JOB_LIST } from '@walnut-server/const/app/cleanup'

/**
 * Auth 指标名与标签白名单 —— R3-B0 的基数约束真源。
 *
 * 只有枚举 / 受控值可以进标签：realm、client_type、method、result、code、scope、source、
 * stage、decision、reason、job；
 * 禁止 userId / jti / sessionId / deviceId / IP / 邮箱 / 手机号 / 原始 URL / 异常消息。
 * 每个指标显式声明标签集合，新增标签必须同时改本文件（单测会红）。
 * 指标名统一 `walnut_auth_`；默认进程指标由 `MetricsService` 用 `walnut_` 前缀注册。
 */

export const AUTH_METRIC_NAMES = {
  /** 现役会话数（Gauge；由 api 侧周期采集，见 observability 文档） */
  sessionsActive: 'walnut_auth_sessions_active',
  /** 登录尝试（成功 / 失败统一入口：SysLogAuthSharedService.recordAuth） */
  loginAttempts: 'walnut_auth_login_attempts_total',
  /** 40120-40124 受控拒绝 */
  securityErrors: 'walnut_auth_security_errors_total',
  /** RT 重用检测（宽限期外） */
  rtReuse: 'walnut_auth_rt_reuse_total',
  /** authzVersion 失配 */
  authzVersionMismatch: 'walnut_auth_authz_version_mismatch_total',
  /** 端级策略缓存读取结果 */
  policyCache: 'walnut_auth_policy_cache_total',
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
} as const

export type IAuthMetricName = (typeof AUTH_METRIC_NAMES)[keyof typeof AUTH_METRIC_NAMES]

/** 每项指标的标签集合（顺序即 wire 顺序；单测按此集合对账） */
export const AUTH_METRIC_LABELS: Readonly<
  Record<keyof typeof AUTH_METRIC_NAMES, readonly string[]>
> = {
  sessionsActive: ['realm', 'client_type'],
  loginAttempts: ['method', 'realm', 'client_type', 'result'],
  securityErrors: ['code', 'scope'],
  rtReuse: ['client_type'],
  authzVersionMismatch: ['source'],
  policyCache: ['result'],
  admissionObserve: ['stage', 'reason', 'decision'],
  admissionWouldDeny: ['code'],
  contextMissing: ['stage'],
  cleanupLastSuccessTimestamp: ['job'],
  cleanupLastDeleted: ['job'],
  cleanupLastDuration: ['job'],
  cleanupConsecutiveFailures: ['job'],
  cleanupDryRun: ['job'],
}

/** 允许出现在 Auth 指标里的标签名（新增必须先扩这里 + 评审） */
export const ALLOWED_AUTH_LABEL_NAMES = [
  'realm',
  'client_type',
  'method',
  'result',
  'code',
  'scope',
  'source',
  'stage',
  'decision',
  'reason',
  'job',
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
 * 清理任务的 `job` 标签白名单（固定值集，来自 const 的任务名）。
 * 非法值归一 `unknown`，绝不把调用方拼接的字符串带进标签。
 */
export const AUTH_CLEANUP_JOBS = AUTH_CLEANUP_JOB_LIST
export type IAuthCleanupJob = IWalnutAdminConstAppCleanupJob | 'unknown'
