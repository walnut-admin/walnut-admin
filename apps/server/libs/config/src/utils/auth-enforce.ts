import type { IWalnutAdminConstAppAuthAdmissionMode } from '@walnut-server/const/app/auth'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isWalnutAdminAuthAdmissionMode } from '@walnut-server/const/app/auth'
import {
  AUTH_ADMISSION_SOURCE_DIGEST_PATTERN,
  resolveAuthAdmissionSourceDigest,
} from './auth-admission-source-digest'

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
 * 生产 fail-closed 闸（BE-01）：production 不允许 observe（未设置 / 显式 observe 都算）——
 * observe 下已认证请求的 `@RequireRealm` / `@RequireClientType` 只记 would_deny 不拒绝。
 * `AUTH_ALLOW_OBSERVE_IN_PROD=1` 是唯一显式豁免（临时观察 / 回滚窗口）；dev / test / stage 不受影响。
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
  if (admission.mode !== 'observe') return

  throw new Error(
    '[config] NODE_ENV=production 但 AUTH_ADMISSION_MODE 为 observe（或未设置）：生产禁止' +
      '观察模式（fail-open，@RequireRealm / @RequireClientType 对已认证请求不 enforce）。' +
      '请显式设置 AUTH_ADMISSION_MODE=entry / all / default-deny，或设置 ' +
      'AUTH_ALLOW_OBSERVE_IN_PROD=1 明确接受临时观察 / 回滚窗口（不得长期使用）。',
  )
}

/**
 * K6 覆盖清单启动闸（生产 `all` / `default-deny`）：清单由 `pnpm walnut auth:manifest` 生成。
 *
 * 判据：严格 ISO `generatedAt`、七个 totals 非负整数、handlers/controllers > 0、五个缺失计数为 0、
 * `allZero` 与实算一致、`sourceDigest` == 当前代码（源码树现算 / 镜像读 dist 构建产物）。
 * 只有 `AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1` + 未过期的 `..._ALLOW_STALE_UNTIL`（严格
 * `YYYY-MM-DD`，UTC 日终）能把 digest 不匹配降级为 warn；缺有效期 / 已过期都启动失败。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/runbook.md
 */
export interface IAuthAdmissionCoverageManifestTotals {
  handlers: number
  controllers: number
  missingRealm: number
  missingCategory: number
  missingPublicReason: number
  classPublicUnscoped: number
  socketUncovered: number
}

export const AUTH_ADMISSION_MANIFEST_REQUIRED_TOTALS = [
  'handlers',
  'controllers',
  'missingRealm',
  'missingCategory',
  'missingPublicReason',
  'classPublicUnscoped',
  'socketUncovered',
] as const satisfies readonly (keyof IAuthAdmissionCoverageManifestTotals)[]

/** 缺失计数（不含 handlers / controllers —— 那两个是「扫描面有牙」的计数） */
export const AUTH_ADMISSION_MANIFEST_MISSING_TOTALS = [
  'missingRealm',
  'missingCategory',
  'missingPublicReason',
  'classPublicUnscoped',
  'socketUncovered',
] as const satisfies readonly (keyof IAuthAdmissionCoverageManifestTotals)[]

export interface IAuthAdmissionCoverageManifestGateOptions {
  /** 注入「当前代码」的 digest（用例 / 特殊部署）；缺省按本模块位置解析源码树或构建产物 */
  currentSourceDigest?: string | null
  /** warn 出口（缺省 `console.warn`）；allow-stale / 遗留 UNTIL 会用到 */
  warn?: (message: string) => void
  /** 当前时间（毫秒；用例注入固定时间，缺省 `Date.now`） */
  now?: () => number
}

/**
 * `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL` 的唯一判据：严格 `YYYY-MM-DD`（真实日历日期）。
 * 到期时刻是 UTC 当日日终（次日 00:00:00Z 起判定过期），避免「今天设置今天就过期」。
 */
export const AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 解析到期日 → UTC 日终毫秒；未设置返回 null，非法 / 不存在的日期返回 null（调用方区分是否配置） */
export function parseAuthManifestAllowStaleUntil(value: unknown): number | null {
  if (value === undefined || value === null) return null

  const normalized = String(value).trim()
  if (!AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL_PATTERN.test(normalized)) return null

  const dayStart = Date.parse(`${normalized}T00:00:00.000Z`)
  if (Number.isNaN(dayStart)) return null
  // 拦住「正则合法但日历上不存在」的日期
  if (new Date(dayStart).toISOString().slice(0, 10) !== normalized) return null

  return dayStart + 24 * 60 * 60 * 1000
}

/** 严格 ISO：与 `auth-metadata.report.ts` 的 `isAuthMetadataIsoTimestamp` 同一判据 */
function isStrictIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const time = Date.parse(value)
  return !Number.isNaN(time) && new Date(time).toISOString() === value
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function formatManifestCounts(totals: IAuthAdmissionCoverageManifestTotals): string {
  return AUTH_ADMISSION_MANIFEST_MISSING_TOTALS.map((key) => `${key}=${String(totals[key])}`).join(
    ' ',
  )
}

export function assertAuthAdmissionCoverageManifest(
  env: Record<string, unknown>,
  options: IAuthAdmissionCoverageManifestGateOptions = {},
): void {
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
        '指向 `pnpm walnut auth:manifest` 生成的覆盖清单（仓库内为 ' +
        'apps/server/auth-admission-coverage.json；未回填元数据时全量 fail-closed 会误拒）。',
    )
  }

  // 脏值不静默回落：无论 digest 是否匹配，非法值都启动失败（与其它布尔 env 同口径）。
  const allowStale = readAuthBooleanFlag(
    env.AUTH_ADMISSION_MANIFEST_ALLOW_STALE,
    'AUTH_ADMISSION_MANIFEST_ALLOW_STALE',
  )

  const warn = options.warn ?? ((message: string) => console.warn(message))
  const now = options.now ?? Date.now

  // allow-stale 必须有明确的到期日：永久豁免会让 digest 失配永远不可见。
  const rawUntil = env.AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL
  const untilRaw = rawUntil === undefined || rawUntil === null ? '' : String(rawUntil).trim()
  const untilExpiry = untilRaw === '' ? null : parseAuthManifestAllowStaleUntil(untilRaw)

  if (allowStale.enabled) {
    if (untilRaw === '') {
      throw new Error(
        '[config] AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1 时必须同时设置 ' +
          'AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL（严格 YYYY-MM-DD）：永久 allow-stale ' +
          '会无声掩盖清单与源码的 digest 失配。',
      )
    }

    if (untilExpiry === null) {
      throw new Error(
        `[config] AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL=${untilRaw} 非法：` +
          '只接受严格 YYYY-MM-DD（真实日历日期，UTC 日终到期）。',
      )
    }

    if (now() >= untilExpiry) {
      throw new Error(
        `[config] AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL=${untilRaw} 已过期：` +
          'allow-stale 豁免只用于临时窗口，过期后拒绝启动。请重新生成覆盖清单，不要续期过期豁免。',
      )
    }
  } else if (untilRaw !== '') {
    // 遗留配置不静默：没有开启 allow-stale 时它不参与任何判定，但必须让部署方看见并删除。
    warn(
      `[config] AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL=${untilRaw} 已设置但未启用：` +
        'AUTH_ADMISSION_MANIFEST_ALLOW_STALE 不是 1/true，该值不生效。' +
        '请删除遗留配置，或同时设置 AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1（受有效期约束）。',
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

  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(
      `[config] AUTH_ADMISSION_COVERAGE_MANIFEST=${manifestPath} 不是有效的覆盖清单：` +
        '顶层必须是对象（由 `pnpm walnut auth:manifest` 生成）。',
    )
  }

  const manifest = parsed as {
    generatedAt?: unknown
    sourceDigest?: unknown
    totals?: unknown
    allZero?: unknown
  }

  if (!isStrictIsoTimestamp(manifest.generatedAt)) {
    throw new Error(
      `[config] AUTH_ADMISSION_COVERAGE_MANIFEST=${manifestPath} 的 generatedAt 不是严格 ISO 时间：` +
        '请用 `pnpm walnut auth:manifest` 重新生成，不要手写。',
    )
  }

  if (
    manifest.totals === null ||
    typeof manifest.totals !== 'object' ||
    Array.isArray(manifest.totals)
  ) {
    throw new Error(
      `[config] AUTH_ADMISSION_COVERAGE_MANIFEST=${manifestPath} 缺少 totals（清单不完整）。`,
    )
  }

  const rawTotals = manifest.totals as Record<string, unknown>
  const invalidKeys = AUTH_ADMISSION_MANIFEST_REQUIRED_TOTALS.filter(
    (key) => !isNonNegativeInteger(rawTotals[key]),
  )
  if (invalidKeys.length > 0) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 的 totals 不完整或非法（必须是非负整数）：` +
        `${invalidKeys.join(' / ')}。请用 \`pnpm walnut auth:manifest\` 重新生成。`,
    )
  }

  const totals = Object.fromEntries(
    AUTH_ADMISSION_MANIFEST_REQUIRED_TOTALS.map((key) => [key, rawTotals[key] as number]),
  ) as unknown as IAuthAdmissionCoverageManifestTotals

  if (totals.handlers <= 0 || totals.controllers <= 0) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 的扫描面为空（handlers=${totals.handlers} ` +
        `controllers=${totals.controllers}）：零值伪造 / 空扫描面不能作为生产准入依据。`,
    )
  }

  const missing = AUTH_ADMISSION_MANIFEST_MISSING_TOTALS.reduce((sum, key) => sum + totals[key], 0)
  if (missing > 0) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 显示 ${missing} 项准入元数据缺失（${formatManifestCounts(totals)}）：` +
        '生产 all / default-deny 会误拒端点。请先回填元数据并重新生成清单。',
    )
  }

  const computedAllZero = AUTH_ADMISSION_MANIFEST_MISSING_TOTALS.every((key) => totals[key] === 0)
  if (manifest.allZero !== computedAllZero) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 的 allZero=${String(manifest.allZero)} 与实际计数不一致：` +
        '清单自相矛盾，拒绝启动（请重新生成）。',
    )
  }

  if (
    typeof manifest.sourceDigest !== 'string' ||
    !AUTH_ADMISSION_SOURCE_DIGEST_PATTERN.test(manifest.sourceDigest)
  ) {
    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 的 sourceDigest 缺失或非法（期望 sha256:<64 hex>）：` +
        '请用 `pnpm walnut auth:manifest` 重新生成。',
    )
  }

  const currentSourceDigest =
    options.currentSourceDigest === undefined
      ? resolveAuthAdmissionSourceDigest()
      : options.currentSourceDigest

  if (currentSourceDigest === null || currentSourceDigest !== manifest.sourceDigest) {
    const detail =
      currentSourceDigest === null
        ? '无法确定当前代码的源码 digest（没有源码树 / 构建产物，或两者同时存在但不一致）'
        : `清单 sourceDigest=${manifest.sourceDigest}，当前代码=${currentSourceDigest}`

    if (allowStale.enabled) {
      warn(
        `[config] AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1（到期日 ${untilRaw}，UTC 日终）：` +
          `跳过覆盖清单源码绑定校验。${detail}。` +
          '这会让「清单对应哪份代码」重新变成人工核对；只用于临时窗口，并尽快重新生成清单。',
      )
      return
    }

    throw new Error(
      `[config] 覆盖清单 ${manifestPath} 与当前代码不匹配：${detail}。` +
        '请用 `pnpm walnut auth:manifest` 重新生成并随本次改动提交；' +
        '确认只是临时错配时可显式设置 AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1 并同时设置 ' +
        'AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL=YYYY-MM-DD（启动 warn，不静默通过）。',
    )
  }
}
