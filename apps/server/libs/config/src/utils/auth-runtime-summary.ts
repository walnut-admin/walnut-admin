import type { IWalnutAuthConfig } from '../modules/auth.config'

/**
 * 启动日志 `[AuthConfig]` 的唯一格式化入口。
 * 只输出生效值 + 来源（env / default），不输出任何 secret；入参的其它字段一律不读。
 * 生产未显式设置开关时只发 warn（不阻断启动），warn 行点名 env 与 runbook。
 */

export interface IAuthRuntimeSummaryOptions {
  /** `NODE_ENV`（仅用于摘要与 prod warn 判据） */
  nodeEnv?: string | undefined
}

function modeLabel(enabled: boolean): 'enforce' | 'observe' {
  return enabled ? 'enforce' : 'observe'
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
    `obligations=${admission.obligations}(source=${sourceLabel(admission.obligationsExplicit)}) ` +
    `realmEnforce=${modeLabel(client.realmEnforce)}(source=${sourceLabel(client.realmEnforceExplicit)}) ` +
    `clientEnforce=${modeLabel(client.clientEnforce)}(source=${sourceLabel(client.clientEnforceExplicit)}) ` +
    `reuseGraceSeconds=${client.reuseGraceSeconds} ` +
    `maxSessions=${client.fallbackMaxSessions} ` +
    `absoluteTtlAdmin=${client.absoluteTtlAdmin}s ` +
    `absoluteTtlApp=${client.absoluteTtlApp}s`
  )
}

/** prod 未显式设置开关时的 warn 行（不含 secret；不阻断启动） */
export function authRuntimeWarnings(
  config: IWalnutAuthConfig,
  options: IAuthRuntimeSummaryOptions = {},
): string[] {
  if (!isProduction(options.nodeEnv)) {
    return []
  }

  const warnings: string[] = []
  const client = config.client

  if (!client.realmEnforceExplicit) {
    warnings.push(
      '[AuthConfig] AUTH_REALM_ENFORCE 未显式设置：当前按观察模式运行。' +
        '生产应按上线 / 回滚 runbook 显式设置 0 或 1（观察窗口结束后切 1，回滚改回 0）。',
    )
  }

  if (!client.clientEnforceExplicit) {
    warnings.push(
      '[AuthConfig] AUTH_CLIENT_ENFORCE 未显式设置：当前按观察模式运行。' +
        '生产应按上线 / 回滚 runbook 显式设置 0 或 1（确认 [AuthClientObserve] 干净后再切 1）。',
    )
  }

  return warnings
}
