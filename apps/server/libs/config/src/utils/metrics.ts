import process from 'node:process'

/**
 * `/internal/metrics` 的 env 解析与启动闸（R3-B0）。
 *
 * `registerAs` 与 `validateConfig` 必须共用同一份口径，否则「启用了但 token 没加载」
 * 只会在请求 401 时才暴露。开关只接受 `0/1/true/false`（空串 = 未配置），脏值启动
 * 失败；启用时 token >= 32 字符，错误信息只点名变量、**不回显 token 值**。
 */

/** 与 apps/api 的 metrics.composition 同口径：32 字符 = 32 字节密钥的保守下限 */
export const METRICS_TOKEN_MIN_LENGTH = 32

const METRICS_ENABLED_TRUE = new Set(['1', 'true'])
const METRICS_ENABLED_FALSE = new Set(['0', 'false'])

/** 归一化可选的布尔字符串：空串 / undefined 视同未配置；脏值抛错（不静默回落） */
export function readMetricsEnabledFlag(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value !== 'string') {
    throw new TypeError(
      `[config] METRICS_ENABLED 只接受 0/1/true/false（大小写不敏感），实际类型为 ${typeof value}`,
    )
  }

  const normalized = value.trim().toLowerCase()
  if (normalized === '') return false
  if (METRICS_ENABLED_TRUE.has(normalized)) return true

  if (METRICS_ENABLED_FALSE.has(normalized)) return false

  throw new Error(
    `[config] METRICS_ENABLED 的值非法（只接受 0/1/true/false，大小写不敏感）；` +
      `不会静默回落为关闭 —— 否则部署以为启用了指标，实际端点 404`,
  )
}

function readToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 启动闸：启用时 token 必须存在且 >= 32 字符。
 * 未启用时不要求 token（留着也无害，端点仍 404）。
 */
export function assertMetricsEnv(config: Record<string, unknown>): void {
  const enabled = readMetricsEnabledFlag(config.METRICS_ENABLED)
  if (!enabled) return

  const token = readToken(config.METRICS_TOKEN)

  if (token === undefined || token.length < METRICS_TOKEN_MIN_LENGTH) {
    throw new Error(
      `[config] METRICS_ENABLED=true 时必须配置 METRICS_TOKEN（至少 ${METRICS_TOKEN_MIN_LENGTH} 个字符）。` +
        `token 只放部署密钥 / CI Secret，不要写进仓库明文；缺失时端点会 fail-closed 不挂载。`,
    )
  }
}

/** `app.metrics` 命名空间的形态 */
export interface IWalnutMetricsConfig {
  /** 是否挂载 `/internal/metrics`（默认 false） */
  enabled: boolean
  /** Bearer 抓取凭据（启用时必填 >= 32 字符；未启用时可为 undefined） */
  token: string | undefined
}

/** `app.metrics` 命名空间的构造入口（app.config.ts 与单测共用） */
export function buildMetricsConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): IWalnutMetricsConfig {
  return {
    enabled: readMetricsEnabledFlag(env.METRICS_ENABLED),
    token: readToken(env.METRICS_TOKEN),
  }
}
