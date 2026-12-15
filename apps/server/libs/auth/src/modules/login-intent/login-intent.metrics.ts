import { Injectable, Optional } from '@nestjs/common'
import { Counter } from '@prometheus-io/client'
import { MetricsService, normalizeClientType } from '@walnut-server/observability'

/**
 * Login intent 生命周期指标（计划 §6 / Q3）。
 *
 * 复用 R3-B0 的进程级 `MetricsService` Registry（`/internal/metrics` 同一抓取面），
 * 不新建 Registry / 依赖。标签只允许受控枚举 `kind` / `action` / `client_type` /
 * `result`；禁止 userId / deviceId / ticket / intentRef / IP / verifier 进标签。
 * 计数：create/scan/confirm/exchange（另含 status/cancel 排障）按
 * success / failure / expired / reuse / rate_limited 分桶。
 */

export const LOGIN_INTENT_METRIC_NAME = 'walnut_auth_login_intent_total'

export const LOGIN_INTENT_METRIC_KINDS = ['qr', 'device'] as const
export type ILoginIntentMetricKind = (typeof LOGIN_INTENT_METRIC_KINDS)[number] | 'unknown'

export const LOGIN_INTENT_METRIC_ACTIONS = [
  'create',
  'status',
  'scan',
  'confirm',
  'exchange',
  'cancel',
] as const
export type ILoginIntentMetricAction = (typeof LOGIN_INTENT_METRIC_ACTIONS)[number] | 'unknown'

export const LOGIN_INTENT_METRIC_RESULTS = [
  'success',
  'failure',
  'expired',
  'reuse',
  'rate_limited',
] as const
export type ILoginIntentMetricResult = (typeof LOGIN_INTENT_METRIC_RESULTS)[number] | 'unknown'

export const LOGIN_INTENT_METRIC_LABELS = ['kind', 'action', 'client_type', 'result'] as const

type ILoginIntentMetricLabel = (typeof LOGIN_INTENT_METRIC_LABELS)[number]

const KIND_SET = new Set<string>(LOGIN_INTENT_METRIC_KINDS)
const ACTION_SET = new Set<string>(LOGIN_INTENT_METRIC_ACTIONS)
const RESULT_SET = new Set<string>(LOGIN_INTENT_METRIC_RESULTS)

/** 受控 kind：非法值落 `unknown`（不会制造 cardinality 长尾） */
export function normalizeLoginIntentKind(value: string | null | undefined): ILoginIntentMetricKind {
  return typeof value === 'string' && KIND_SET.has(value)
    ? (value as ILoginIntentMetricKind)
    : 'unknown'
}

export function normalizeLoginIntentAction(
  value: string | null | undefined,
): ILoginIntentMetricAction {
  return typeof value === 'string' && ACTION_SET.has(value)
    ? (value as ILoginIntentMetricAction)
    : 'unknown'
}

export function normalizeLoginIntentResult(
  value: string | null | undefined,
): ILoginIntentMetricResult {
  return typeof value === 'string' && RESULT_SET.has(value)
    ? (value as ILoginIntentMetricResult)
    : 'unknown'
}

@Injectable()
export class LoginIntentMetricsService {
  private readonly counter: Counter<ILoginIntentMetricLabel> | null

  constructor(@Optional() metrics?: MetricsService) {
    this.counter =
      metrics === undefined
        ? null
        : new Counter<ILoginIntentMetricLabel>({
            name: LOGIN_INTENT_METRIC_NAME,
            help: 'Login intent lifecycle outcomes by kind, action, client type and result',
            labelNames: [...LOGIN_INTENT_METRIC_LABELS],
            registers: [metrics.getRegistry()],
          })
  }

  /** 记一条生命周期结果；无 Registry（单测 / worker 未装观测模块）时静默 no-op */
  record(input: {
    kind: string
    action: string
    clientType?: string | null
    result: string
  }): void {
    this.counter?.inc({
      kind: normalizeLoginIntentKind(input.kind),
      action: normalizeLoginIntentAction(input.action),
      client_type: normalizeClientType(input.clientType ?? ''),
      result: normalizeLoginIntentResult(input.result),
    })
  }
}
