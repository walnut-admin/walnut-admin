/**
 * 认证拒绝的指标基线：40120-40124 的计数与结构化日志行。
 * 落点在全局异常过滤器（受控拒绝的唯一出口），按归一化业务码计数，不改认证内核。
 * 生产可观测面是 `[AuthMetrics] <event> {...}` 日志行；进程内计数器只给单测 / 诊断。
 * 隐私：敏感键（jti / token / sessionKey / password / secret / verifyCode / cookie /
 * authorization）一律 `[redacted]`，嵌套对象与数组不展开。
 */

import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

export const WalnutAdminAuthMetric = {
  /** 40120：AT 的 `av` 落后（授权版本失配） */
  AUTHZ_VERSION_STALE: 'authz_version_stale',
  /** 40121：token 的 realm/clientType 与会话记录 / RT 行 / 入口声明不一致 */
  CLIENT_MISMATCH: 'client_mismatch',
  /** 40122：当前端被停用 / 端点不允许该端 */
  CLIENT_NOT_ALLOWED: 'client_not_allowed',
  /** 40123：会话超过绝对上限 */
  SESSION_ABSOLUTE_EXPIRED: 'session_absolute_expired',
  /** 40124：RT jti 轮换后被重放（reuse detection） */
  RT_REUSE_DETECTED: 'rt_reuse_detected',
} as const

export type IWalnutAdminAuthMetric =
  (typeof WalnutAdminAuthMetric)[keyof typeof WalnutAdminAuthMetric]

const RESPONSE_CODE_METRIC: Readonly<Record<number, IWalnutAdminAuthMetric>> = {
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE]:
    WalnutAdminAuthMetric.AUTHZ_VERSION_STALE,
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]:
    WalnutAdminAuthMetric.CLIENT_MISMATCH,
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]:
    WalnutAdminAuthMetric.CLIENT_NOT_ALLOWED,
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]:
    WalnutAdminAuthMetric.SESSION_ABSOLUTE_EXPIRED,
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]:
    WalnutAdminAuthMetric.RT_REUSE_DETECTED,
}

/** 业务码 → 指标事件；非 4012x 返回 null（普通 40101/40000 不混进 auth 档位） */
export function authMetricForResponseCode(code: number | undefined): IWalnutAdminAuthMetric | null {
  if (typeof code !== 'number' || !Number.isFinite(code)) return null
  return RESPONSE_CODE_METRIC[code] ?? null
}

const SENSITIVE_KEY_PATTERN =
  /jti|token|sessionkey|password|secret|verifycode|cookie|authorization/i

export type IWalnutAdminAuthMetricMetaValue = string | number | boolean | null

/** 白名单化元数据：敏感键替换为 [redacted]，嵌套对象 / 数组替换为 [omitted] */
export function sanitizeAuthMetricMeta(
  meta: Record<string, unknown> = {},
): Record<string, IWalnutAdminAuthMetricMetaValue> {
  const sanitized: Record<string, IWalnutAdminAuthMetricMetaValue> = {}

  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[redacted]'
      continue
    }

    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      sanitized[key] = value
      continue
    }

    if (typeof value === 'string') {
      sanitized[key] = value.length > 200 ? `${value.slice(0, 200)}…` : value
      continue
    }

    sanitized[key] = '[omitted]'
  }

  return sanitized
}

/** 结构化指标行（保留 `[AuthMetrics]` 前缀给日志采集器按 event 检索） */
export function formatAuthMetricLine(
  metric: IWalnutAdminAuthMetric,
  meta: Record<string, unknown> = {},
): string {
  return `[AuthMetrics] ${metric} ${JSON.stringify(sanitizeAuthMetricMeta(meta))}`
}

export interface IWalnutAdminAuthMetricsSnapshot {
  total: number
  byMetric: Record<string, number>
}

/** 进程内计数器（单测 / 诊断；多实例聚合读日志行） */
export class AuthResponseMetricsCounter {
  private total = 0
  private readonly byMetric = new Map<string, number>()

  increment(metric: IWalnutAdminAuthMetric): void {
    this.total += 1
    this.byMetric.set(metric, (this.byMetric.get(metric) ?? 0) + 1)
  }

  getSnapshot(): IWalnutAdminAuthMetricsSnapshot {
    return {
      total: this.total,
      byMetric: Object.fromEntries(this.byMetric),
    }
  }

  reset(): void {
    this.total = 0
    this.byMetric.clear()
  }
}

/** 全局单例：异常过滤器与单测共用同一份计数 */
export const authResponseMetrics = new AuthResponseMetricsCounter()

export function resetAuthResponseMetrics(): void {
  authResponseMetrics.reset()
}
