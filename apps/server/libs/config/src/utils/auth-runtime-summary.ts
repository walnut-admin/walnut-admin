import type { IWalnutAuthConfig } from '../modules/auth.config'

/**
 * 启动日志 `[AuthConfig]` 的唯一格式化入口。
 * 只输出生效值 + 来源（env / default），不输出任何 secret；入参的其它字段一律不读。
 * K6 后摘要只保留 `admissionMode` 一个准入轴：旧开关 / obligations 已删除。
 */

export interface IAuthRuntimeSummaryOptions {
  /** `NODE_ENV`（仅用于摘要与 prod warn 判据） */
  nodeEnv?: string | undefined
}

function sourceLabel(explicit: boolean): 'env' | 'default' {
  return explicit ? 'env' : 'default'
}

function isProduction(nodeEnv: string | undefined): boolean {
  return nodeEnv?.trim().toLowerCase() === 'production'
}

/** 格式化启动摘要行（单行，便于 grep / 日志采集） */
export function formatAuthRuntimeSummary(
  config: IWalnutAuthConfig,
  options: IAuthRuntimeSummaryOptions = {},
): string {
  const client = config.client
  const admission = config.admission

  return (
    `[AuthConfig] nodeEnv=${options.nodeEnv ?? 'unknown'} ` +
    `admissionMode=${admission.mode}(source=${sourceLabel(admission.explicit)}) ` +
    `reuseGraceSeconds=${client.reuseGraceSeconds} ` +
    `maxSessions=${client.fallbackMaxSessions} ` +
    `absoluteTtlAdmin=${client.absoluteTtlAdmin}s ` +
    `absoluteTtlApp=${client.absoluteTtlApp}s`
  )
}

/**
 * prod 观察模式的 warn 行（不含 secret；不阻断启动）。
 * `assertAuthObserveAllowedInProd` 已保证生产必须显式设置非 observe 模式（或显式豁免），
 * 这里的 warn 用于让「生产仍处于 observe」在日志里持续可见（豁免窗口）。
 */
export function authRuntimeWarnings(
  config: IWalnutAuthConfig,
  options: IAuthRuntimeSummaryOptions = {},
): string[] {
  if (!isProduction(options.nodeEnv)) {
    return []
  }

  if (config.admission.mode !== 'observe') {
    return []
  }

  return [
    '[AuthConfig] AUTH_ADMISSION_MODE=observe：生产当前处于观察模式。' +
      '观察窗口结束后应切到 entry / all / default-deny；紧急回滚可回到 observe。',
  ]
}
