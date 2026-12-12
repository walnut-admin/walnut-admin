import type { IWalnutAdminConstAppAuthAdmissionMode } from '@walnut-server/const/app/auth'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isWalnutAdminAuthAdmissionMode } from '@walnut-server/const/app/auth'

/**
 * `AUTH_ADMISSION_MODE` 是**唯一**的准入开关（K6）：
 * - 未设置 / 空串 → `observe`，`explicit=false`；
 * - `observe` / `entry` / `all` / `default-deny` → 原值，`explicit=true`；
 * - 其它值抛受控错误（脏值不静默回落）。
 *
 * K6 已删除 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS`
 * 的解析与 config 字段。部署环境仍设置旧 env 不会启动失败：它们被完全忽略，
 * 只由 `legacyAuthEnvWarnings` 在启动日志里点名（见 main.ts）。
 */
export interface IWalnutAuthAdmissionModeResolution {
  mode: IWalnutAdminConstAppAuthAdmissionMode
  explicit: boolean
}

export const AUTH_ADMISSION_MODE_ALLOWED_VALUES = 'observe/entry/all/default-deny'

/** K6：已删除的历史开关。出现即忽略 + 启动 warn（不再参与任何判定）。 */
export const LEGACY_AUTH_ENV_NAMES = [
  'AUTH_REALM_ENFORCE',
  'AUTH_CLIENT_ENFORCE',
  'AUTH_ADMISSION_OBLIGATIONS',
] as const

/** 唯一的准入模式解析口径（启动校验 / ConfigService 工厂共用） */
export function readAuthAdmissionMode(
  value: unknown,
  envName = 'AUTH_ADMISSION_MODE',
): IWalnutAuthAdmissionModeResolution {
  if (value === undefined || value === null) {
    return { mode: 'observe', explicit: false }
  }

  const normalized = String(value).trim().toLowerCase()

  if (normalized === '') {
    return { mode: 'observe', explicit: false }
  }

  if (isWalnutAdminAuthAdmissionMode(normalized)) {
    return { mode: normalized, explicit: true }
  }

  throw new Error(
    `[config] ${envName}=${String(value)} 非法：只接受 ${AUTH_ADMISSION_MODE_ALLOWED_VALUES}` +
      '（大小写不敏感；未设置或空值 = observe）。',
  )
}

/** 启动校验入口：只校验 `AUTH_ADMISSION_MODE`（旧开关已删除，不参与解析） */
export function assertAuthEnforceEnv(env: Record<string, unknown>): void {
  readAuthAdmissionMode(env.AUTH_ADMISSION_MODE, 'AUTH_ADMISSION_MODE')
}

/**
 * 旧开关的启动告警：出现即忽略（不失败），但必须让部署方看见并删除。
 * 不含值（避免把历史配置原文写进日志）；只点名 env。
 */
export function legacyAuthEnvWarnings(env: Record<string, unknown>): string[] {
  return LEGACY_AUTH_ENV_NAMES.filter((name) => env[name] !== undefined).map(
    (name) =>
      `[AuthConfig] ${name} 已废弃（K6 起忽略该值）：准入只由 AUTH_ADMISSION_MODE 决定。` +
      '请从部署环境 / env 文件中删除。',
  )
}

const TRUE_VALUES = new Set(['1', 'true'])
const FALSE_VALUES = new Set(['0', 'false'])

export interface IWalnutAuthBooleanFlag {
  enabled: boolean
  explicit: boolean
}

/** 生产观察豁免的解析口径：0/1/true/false（脏值启动失败，不静默回落） */
export function readAuthBooleanFlag(value: unknown, envName: string): IWalnutAuthBooleanFlag {
  if (value === undefined || value === null) {
    return { enabled: false, explicit: false }
  }

  const normalized = String(value).trim().toLowerCase()

  if (normalized === '') {
    return { enabled: false, explicit: false }
  }

  if (TRUE_VALUES.has(normalized)) {
    return { enabled: true, explicit: true }
  }

  if (FALSE_VALUES.has(normalized)) {
    return { enabled: false, explicit: true }
  }

  throw new Error(
    `[config] ${envName}=${String(value)} 非法：只接受 0/1/true/false（大小写不敏感）。`,
  )
}

/**
 * 生产环境的 fail-closed 闸：`NODE_ENV=production` 时必须显式设置
 * `AUTH_ADMISSION_MODE`，否则漏配会让生产静默停在 observe（只有 warn，日志采集
 * 可能看不到）。`AUTH_ALLOW_OBSERVE_IN_PROD=1` 是唯一显式豁免（临时观察窗口用）。
 */
export function assertAuthObserveAllowedInProd(env: Record<string, unknown>): void {
  const nodeEnv = typeof env.NODE_ENV === 'string' ? env.NODE_ENV.trim().toLowerCase() : ''
  if (nodeEnv !== 'production') return

  const exemption = readAuthBooleanFlag(
    env.AUTH_ALLOW_OBSERVE_IN_PROD,
    'AUTH_ALLOW_OBSERVE_IN_PROD',
  )
  if (exemption.enabled) return

  const admission = readAuthAdmissionMode(env.AUTH_ADMISSION_MODE, 'AUTH_ADMISSION_MODE')
  if (admission.explicit) return

  throw new Error(
    '[config] NODE_ENV=production 但 AUTH_ADMISSION_MODE 未显式设置：生产禁止默认观察模式（fail-open）。' +
      '请显式设置 observe / entry / all / default-deny，或设置 AUTH_ALLOW_OBSERVE_IN_PROD=1 ' +
      '明确接受观察模式（临时窗口）。',
  )
}

/**
 * K6 覆盖清单启动闸（生产 `all` / `default-deny`）：清单由 `auth-metadata.report.ts` 生成；
 * 缺文件 / 不可解析 / 覆盖不完整都拒绝启动。`generatedAt` 与发布批次的人工核对留 T2。
 */
export function assertAuthAdmissionCoverageManifest(env: Record<string, unknown>): void {
  const nodeEnv = typeof env.NODE_ENV === 'string' ? env.NODE_ENV.trim().toLowerCase() : ''
  if (nodeEnv !== 'production') return

  const admission = readAuthAdmissionMode(env.AUTH_ADMISSION_MODE, 'AUTH_ADMISSION_MODE')
  if (admission.mode !== 'all' && admission.mode !== 'default-deny') return

  const rawPath = env.AUTH_ADMISSION_COVERAGE_MANIFEST
  const manifestPath = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (manifestPath === '') {
    throw new Error(
      '[config] NODE_ENV=production 且 AUTH_ADMISSION_MODE=' +
        `${admission.mode} 时必须设置 AUTH_ADMISSION_COVERAGE_MANIFEST：` +
        '指向 auth-metadata.report.ts 生成的覆盖清单（未回填元数据时全量 fail-closed 会误拒）。',
    )
  }

  const absPath = resolve(manifestPath)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(absPath, 'utf8'))
  } catch (error) {
    throw new Error(
      `[config] 无法读取 AUTH_ADMISSION_COVERAGE_MANIFEST=${manifestPath}：` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }

  const report = parsed as {
    generatedAt?: unknown
    totals?: Record<string, unknown>
  }
  const totals = report.totals
  if (
    typeof report.generatedAt !== 'string' ||
    Number.isNaN(new Date(report.generatedAt).getTime()) ||
    totals === undefined ||
    typeof totals !== 'object'
  ) {
    throw new Error(
      `[config] AUTH_ADMISSION_COVERAGE_MANIFEST=${manifestPath} 不是有效的覆盖清单：` +
        '缺少 generatedAt 或 totals。',
    )
  }

  const incompleteKeys = [
    'missingCategory',
    'publicMissingReason',
    'classLevelPublicNotNarrowed',
    'socketsUncovered',
  ] as const
  const incompleteValues = incompleteKeys.map((key) => totals[key])
  if (incompleteValues.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 的 totals 不完整：` +
        `必须包含 ${incompleteKeys.join(' / ')}。`,
    )
  }

  const incomplete = incompleteValues.reduce<number>((sum, value) => sum + (value as number), 0)

  if (incomplete > 0) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 显示 ${incomplete} 项准入元数据缺失：` +
        '生产 all / default-deny 会误拒端点。请先回填元数据并重新生成清单。',
    )
  }
}
