import type {
  IObservationThresholdsResolution,
  IObservationWindowEvaluation,
  IObservationWindowInput,
} from './policy-center.observation'
import { evaluateObservationWindow } from './policy-center.observation'

/**
 * Policy Center 只读观察报告 / 评估器（AU-30）。
 *
 * 定位：30 天观察期的只读评估面（LLM/owner 周报 / 到期评审用），**不写库、不改 mode、
 * 不自动晋升 enforce**；晋升必须走显式、带 reason / expectedVersion 的 mode 变更并留审计。
 * 事实样本（samples / denyRate）由 Prometheus / 观察记录提供，CLI 只负责按当前生效
 * `auth.observation.thresholds` 调 `evaluateObservationWindow` 并输出可核对结果。
 */

export interface IObservationReportCliOptions {
  help: boolean
  json: boolean
  startedAt?: string
  expiresAt?: string
  now?: string
  samples?: number
  denyRate?: number
}

export interface IObservationReportResult {
  resolution: IObservationThresholdsResolution
  evaluation: IObservationWindowEvaluation
}

export const OBSERVATION_REPORT_USAGE = [
  '本地: pnpm -C apps/server auth:observation:report:dev -- --started-at <iso> --samples <n> --deny-rate <0..1> [--expires-at <iso>] [--now <iso>] [--json]',
  '生产镜像: docker compose exec backend node dist/apps/cli/src/auth-observation-report.js --started-at <iso> --samples <n> --deny-rate <0..1> [--json]',
  '',
  '  --started-at <iso>   观察期开始（必填）',
  '  --expires-at <iso>   计划到期；缺省 = started-at + 生效 windowDays',
  '  --now <iso>          评估时刻；缺省当前时间',
  '  --samples <n>        已收集样本数（非负整数，必填）',
  '  --deny-rate <0..1>   观察期真实拒绝率（0..1 小数，必填）',
  '  --json               机器可读输出',
  '  --help / -h          显示帮助',
  '',
  '只读评估：不写库、不改 mode、不自动晋升 enforce；晋升需显式 mode 变更（reason + expectedVersion + 审计）。',
].join('\n')

function usageError(message: string): Error {
  return new Error(`${message}\n\n${OBSERVATION_REPORT_USAGE}`)
}

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--')) {
    throw usageError(`${flag} 缺少取值`)
  }
  return value
}

function parseIsoFlag(flag: string, value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw usageError(`${flag} 不是合法 ISO 时间: ${value}`)
  }
  return parsed.toISOString()
}

/** 解析 argv（不含 node / 脚本路径）；缺必填项 / 非法数值一律抛错，不静默降级 */
export function parseObservationReportArgv(argv: readonly string[]): IObservationReportCliOptions {
  const options: IObservationReportCliOptions = { help: false, json: false }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined || arg === '--') continue

    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg === '--json') {
      options.json = true
      continue
    }

    if (
      arg === '--started-at' ||
      arg === '--expires-at' ||
      arg === '--now' ||
      arg === '--samples' ||
      arg === '--deny-rate'
    ) {
      const value = takeValue(argv, index, arg)
      index += 1
      if (arg === '--started-at') {
        options.startedAt = parseIsoFlag(arg, value)
      } else if (arg === '--expires-at') {
        options.expiresAt = parseIsoFlag(arg, value)
      } else if (arg === '--now') {
        options.now = parseIsoFlag(arg, value)
      } else if (arg === '--samples') {
        if (!/^\d+$/.test(value)) {
          throw usageError(`--samples 必须是非负整数: ${value}`)
        }
        const parsed = Number(value)
        if (!Number.isSafeInteger(parsed)) {
          throw usageError(`--samples 超出安全整数范围: ${value}`)
        }
        options.samples = parsed
      } else {
        const parsed = Number(value)
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          throw usageError(`--deny-rate 必须是 0..1 之间的小数: ${value}`)
        }
        options.denyRate = parsed
      }
      continue
    }

    if (arg.startsWith('-')) {
      throw usageError(`不认识的参数: ${arg}`)
    }
    throw usageError(`不接受位置参数: ${arg}`)
  }

  if (!options.help) {
    if (options.startedAt === undefined) throw usageError('缺少必填参数 --started-at')
    if (options.samples === undefined) throw usageError('缺少必填参数 --samples')
    if (options.denyRate === undefined) throw usageError('缺少必填参数 --deny-rate')
  }

  return options
}

export function observationInputOf(options: IObservationReportCliOptions): IObservationWindowInput {
  if (options.startedAt === undefined || options.samples === undefined) {
    throw usageError('缺少 --started-at / --samples')
  }
  if (options.denyRate === undefined) {
    throw usageError('缺少 --deny-rate')
  }
  return {
    startedAt: options.startedAt,
    ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
    ...(options.now === undefined ? {} : { now: options.now }),
    samples: options.samples,
    denyRate: options.denyRate,
  }
}

/** 纯函数：给定事实样本与生效阈值，产出只读评估（不消费外部状态，便于单测 / 复算） */
export function evaluateObservationReport(
  input: IObservationWindowInput,
  resolution: IObservationThresholdsResolution,
): IObservationReportResult {
  return {
    resolution,
    evaluation: evaluateObservationWindow(input, resolution.thresholds),
  }
}

export function serializeObservationReport(result: IObservationReportResult): {
  readOnly: true
  autoPromotion: false
  policyKey: 'auth.observation.thresholds'
  thresholds: IObservationThresholdsResolution['thresholds']
  resolution: {
    mode: IObservationThresholdsResolution['decision']['mode']
    configuredMode: IObservationThresholdsResolution['decision']['configuredMode']
    decision: IObservationThresholdsResolution['decision']['decision']
    reason: IObservationThresholdsResolution['decision']['reason']
    source: IObservationThresholdsResolution['decision']['source']
    version: number
    readFailed: boolean
    expired: boolean
  }
  evaluation: IObservationWindowEvaluation
} {
  const decision = result.resolution.decision
  return {
    readOnly: true,
    autoPromotion: false,
    policyKey: 'auth.observation.thresholds',
    thresholds: result.resolution.thresholds,
    resolution: {
      mode: decision.mode,
      configuredMode: decision.configuredMode,
      decision: decision.decision,
      reason: decision.reason,
      source: decision.source,
      version: decision.version,
      readFailed: decision.readFailed,
      expired: decision.expired,
    },
    evaluation: result.evaluation,
  }
}

export function formatObservationReport(result: IObservationReportResult): string {
  const evaluation = result.evaluation
  const decision = result.resolution.decision

  return (
    `[AuthObservation] readOnly=true autoPromotion=false ` +
    `promotionEligible=${evaluation.promotionEligible} ` +
    `reasons=${evaluation.reasons.join(',')} ` +
    `windowElapsed=${evaluation.windowElapsed} expired=${evaluation.expired} ` +
    `expiresSoon=${evaluation.expiresSoon} ` +
    `startedAt=${evaluation.startedAt ?? 'null'} ` +
    `expiresAt=${evaluation.effectiveExpiresAt ?? 'null'} ` +
    `now=${evaluation.now} samples=${evaluation.samples} denyRate=${evaluation.denyRate}\n` +
    `  thresholds=${JSON.stringify(result.resolution.thresholds)}\n` +
    `  decision=${decision.decision} mode=${decision.mode} configuredMode=${decision.configuredMode} ` +
    `source=${decision.source} version=${decision.version} readFailed=${decision.readFailed} expired=${decision.expired}\n` +
    '  只读评估：不自动晋升 enforce；晋升需显式 mode 变更（reason + expectedVersion + 审计/revision）。'
  )
}

export function formatObservationReportJson(result: IObservationReportResult): string {
  return JSON.stringify(serializeObservationReport(result), null, 2)
}
