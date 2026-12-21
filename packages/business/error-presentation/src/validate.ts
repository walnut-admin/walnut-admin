/**
 * 表校验辅助（纯函数）——把「表写错」变成可读 issue 列表，而不是运行时静默错表现。
 * `validateErrorPresentation()` 检查：A 覆盖率（contract 90 码 ⇔ BASE 逐名相等、无表外键）；
 * B BASE 静态约束（动作 / 主呈现 / route⇔page / notAllowedType / 动作配套 / once / copy 形态与
 * 敏感词 / evidence·group·severity / variant 合并结果）；C override 静态约束（码 / surface / reason /
 * priority / 非空 patch / 合并结果；locked 语义改写不参与）；D 90×3 解析矩阵不变量
 * （ui 派生一致、native 无 toast / not-allowed、页面 / 文案 / 证据 / 来源一致）。
 * `containsSensitiveCopyLeak()` 扫描 _devMsg / challengeId / ticket / deviceId / stack / SQL /
 * IP / 邮箱·URL / 手机号 / JWT。返回 `{ ok, issues, stats }`，不抛错。
 */

import type { PresentationState } from './patch'
import type {
  ErrorPresentationCopy,
  ErrorPresentationRule,
  ErrorPresentationTables,
  ErrorSurface,
  ErrorSurfaceOverride,
  EvidenceClass,
} from './types'
import {
  applyPresentationPatch,
  createPresentationState,
  presentationSemanticSignature,
} from './patch'
import { DEFAULT_ERROR_PRESENTATION_TABLES, resolveErrorPresentation } from './resolve'
import {
  ALL_ERROR_CODES,
  ALL_ERROR_SURFACES,
  deriveErrorUiKind,
  isErrorAction,
  isErrorGroup,
  isErrorNotAllowedReason,
  isErrorPageId,
  isErrorPrimaryAction,
  isErrorSeverity,
  isErrorSurface,
  isErrorTag,
  isEvidenceClass,
  isKnownErrorCode,
} from './vocabulary'

/** 一条可读的校验 issue；`scope` 形如 `base:40000` / `base:40102/variant:0` / `resolved:miniapp:40119`。 */
export interface ErrorPresentationIssue {
  readonly scope: string
  readonly message: string
}

/** 文案 key 的合法形态：`errors.<camelCase>[.<camelCase>…]`。 */
export const COPY_KEY_PATTERN = /^errors(?:\.[A-Za-z][A-Za-z0-9]*)+$/

/** 文案 / key 中不得出现的敏感 / 内部细节模式（命中即 issue）。 */
const SENSITIVE_COPY_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: '_devMsg', pattern: /_(?:devMsg|devmsg)/ },
  {
    label: 'challengeId / availableMethods / ticketId',
    pattern: /challengeId|challenge_id|availableMethods|ticketId/i,
  },
  {
    label: 'wire ticket / cap token / bearer / JWT',
    pattern: /x-sign-ticket|x-cap-token|bearer\s|eyJ[\w-]{10,}/i,
  },
  { label: 'deviceId', pattern: /deviceId|device_id/ },
  {
    label: '内部实现细节（stack / SQL / 连接错误）',
    pattern: /\b(?:stack|stacktrace|sql|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EPIPE)\b/i,
  },
  { label: 'SQL 语句', pattern: /\bselect\b[\s\S]{1,80}\bfrom\b/i },
  { label: 'IP 地址', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/ },
  { label: '邮箱 / URL', pattern: /https?:\/\/|[\w.+-]+@[\w-]+\.[\w.]+/ },
  { label: '手机号', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
]

/** 文案 / key 是否含敏感或内部细节（纯函数）。 */
export function containsSensitiveCopyLeak(text: string): boolean {
  return SENSITIVE_COPY_PATTERNS.some(({ pattern }) => pattern.test(text))
}

export interface ErrorPresentationStats {
  readonly totalCodes: number
  readonly baseRules: number
  readonly overrides: number
  readonly locked: number
  readonly once: number
  readonly evidence: Readonly<Record<EvidenceClass, number>>
  readonly groups: Readonly<Record<string, number>>
  /** 各 surface 的 override 条数；`all` 单列。 */
  readonly overridesBySurface: Readonly<Record<ErrorSurface | 'all', number>>
}

export interface ErrorPresentationValidation {
  readonly ok: boolean
  readonly issues: readonly ErrorPresentationIssue[]
  readonly stats: ErrorPresentationStats
}

function push(issues: ErrorPresentationIssue[], scope: string, message: string): void {
  issues.push({ scope, message })
}

function validateKey(
  value: unknown,
  field: string,
  scope: string,
  issues: ErrorPresentationIssue[],
): void {
  if (typeof value !== 'string' || value.trim() === '') {
    push(issues, scope, `copy.${field} 必须是非空字符串`)
    return
  }
  if (!COPY_KEY_PATTERN.test(value)) {
    push(issues, scope, `copy.${field} 不符合 errors.<camelCase> 形态：${value}`)
  }
  if (containsSensitiveCopyLeak(value)) {
    push(issues, scope, `copy.${field} 含敏感 / 内部细节：${value}`)
  }
}

function validateCopy(
  copy: ErrorPresentationCopy | undefined,
  scope: string,
  issues: ErrorPresentationIssue[],
): void {
  if (copy === undefined || copy === null || typeof copy !== 'object') {
    push(issues, scope, '缺少 copy（需至少 messageKey + fallbackMessage）')
    return
  }
  const { titleKey, messageKey, fallbackTitle, fallbackMessage } = copy
  if (messageKey === undefined) push(issues, scope, 'copy.messageKey 缺失')
  else validateKey(messageKey, 'messageKey', scope, issues)
  if (typeof fallbackMessage !== 'string' || fallbackMessage.trim() === '') {
    push(issues, scope, 'copy.fallbackMessage 必须是非空中文兜底文案')
  } else if (containsSensitiveCopyLeak(fallbackMessage)) {
    push(issues, scope, `copy.fallbackMessage 含敏感 / 内部细节：${fallbackMessage}`)
  }
  if ((titleKey === undefined) !== (fallbackTitle === undefined)) {
    push(issues, scope, 'copy.titleKey 与 copy.fallbackTitle 必须成对出现')
  }
  if (titleKey !== undefined) validateKey(titleKey, 'titleKey', scope, issues)
  if (fallbackTitle !== undefined) {
    if (typeof fallbackTitle !== 'string' || fallbackTitle.trim() === '') {
      push(issues, scope, 'copy.fallbackTitle 必须是非空字符串')
    } else if (containsSensitiveCopyLeak(fallbackTitle)) {
      push(issues, scope, `copy.fallbackTitle 含敏感 / 内部细节：${fallbackTitle}`)
    }
  }
}

const ROUTE_ONLY_ACTIONS = ['retry', 'refresh', 'logout', 'clear-session', 'terminal'] as const

/** 校验一个「已合并后的表现状态」是否满足全部不变量（BASE / variant / override / resolved 共用）。 */
function validateState(
  state: PresentationState,
  scope: string,
  issues: ErrorPresentationIssue[],
  surface?: ErrorSurface,
): void {
  const actions = state.actions
  if (!Array.isArray(actions) || actions.length === 0) {
    push(issues, scope, 'actions 必须是非空数组')
    return
  }
  const rawActions: readonly unknown[] = actions
  for (const action of rawActions) {
    if (typeof action !== 'string' || !isErrorAction(action)) {
      push(issues, scope, `非法 action：${String(action)}`)
    }
  }
  if (new Set(rawActions).size !== rawActions.length) push(issues, scope, 'actions 不得重复')
  const primary = rawActions[0]
  const primaryIsValid = typeof primary === 'string' && isErrorPrimaryAction(primary)
  if (!primaryIsValid) {
    push(issues, scope, `actions[0] 必须是主呈现动作；实际 ${String(primary)}`)
  }
  if (
    rawActions.filter((action) => typeof action === 'string' && isErrorPrimaryAction(action))
      .length !== 1
  ) {
    push(
      issues,
      scope,
      'actions 必须恰好包含一个主呈现动作（route|dialog|toast|inline|silent|log-only）',
    )
  }

  const page = state.page
  const notAllowedType = state.notAllowedType

  if (page !== undefined && !isErrorPageId(page)) push(issues, scope, `非法 page：${String(page)}`)
  if (notAllowedType !== undefined && !isErrorNotAllowedReason(notAllowedType)) {
    push(issues, scope, `非法 notAllowedType：${String(notAllowedType)}`)
  }
  if (primary === 'route') {
    if (page === undefined) push(issues, scope, 'route 主呈现必须带 page')
  } else if (page !== undefined) {
    push(issues, scope, `非 route 主呈现不得带 page（实际 page=${String(page)}）`)
  }
  if (page === 'not-allowed') {
    if (notAllowedType === undefined) push(issues, scope, 'page=not-allowed 必须带 notAllowedType')
  } else if (notAllowedType !== undefined) {
    push(issues, scope, 'notAllowedType 只能与 page=not-allowed 一起出现')
  }

  const has = (action: string): boolean => (rawActions as readonly string[]).includes(action)
  if (has('step-up') && primary !== 'dialog' && primary !== 'route') {
    push(issues, scope, 'step-up 只能配 dialog 或 route 主呈现')
  }
  if (has('reopen-cap') && primary !== 'dialog') {
    push(issues, scope, 'reopen-cap 只能配 dialog 主呈现')
  }
  for (const action of ROUTE_ONLY_ACTIONS) {
    if (has(action) && primary !== 'route') {
      push(issues, scope, `${action} 只能与 route 主呈现一起出现（它是页面级入口 / 终态表现）`)
    }
  }
  if (has('terminal') && page !== 'login') push(issues, scope, 'terminal 必须落 page=login')
  if (state.once && !(primary === 'route' && page === 'login')) {
    push(issues, scope, 'once 只允许用于登录页（route + page=login）')
  }

  if (!Array.isArray(state.tags)) push(issues, scope, 'tags 必须是数组')
  else {
    for (const tag of state.tags) {
      if (!isErrorTag(tag)) push(issues, scope, `非法 tag：${String(tag)}`)
    }
    if (new Set(state.tags).size !== state.tags.length) push(issues, scope, 'tags 不得重复')
  }
  if (!isErrorSeverity(state.severity)) {
    push(issues, scope, `非法 severity：${String(state.severity)}`)
  }

  validateCopy(state.copy, scope, issues)

  if (surface !== undefined && surface !== 'web') {
    if (deriveErrorUiKind(actions) === 'toast') {
      push(issues, scope, `${surface} 无全局 toast：解析结果不得为 toast（应改 inline）`)
    }
    if (page === 'not-allowed') {
      push(issues, scope, `${surface} 无 not-allowed 路由页：不得落 page=not-allowed`)
    }
  }
}

function validateBase(
  base: ErrorPresentationTables['base'],
  issues: ErrorPresentationIssue[],
): void {
  for (const code of ALL_ERROR_CODES) {
    if (base[code] === undefined) push(issues, `base:${code}`, `contract 码 ${code} 缺少 BASE 规则`)
  }
  for (const key of Object.keys(base)) {
    const code = Number(key)
    if (!isKnownErrorCode(code)) push(issues, `base:${key}`, `BASE 含 contract 之外的码：${key}`)
  }

  for (const key of Object.keys(base)) {
    const rule = base[Number(key)]
    if (rule === undefined) continue
    const scope = `base:${key}`
    const state = createPresentationState(rule)
    validateState(state, scope, issues)
    if (!isEvidenceClass(rule.evidence)) {
      push(issues, scope, `非法 evidence：${String(rule.evidence)}`)
    }
    if (!isErrorGroup(rule.group)) push(issues, scope, `非法 group：${String(rule.group)}`)
    if (rule.locked !== undefined && typeof rule.locked !== 'boolean') {
      push(issues, scope, 'locked 必须是 boolean')
    }
    if (rule.once !== undefined && typeof rule.once !== 'boolean') {
      push(issues, scope, 'once 必须是 boolean')
    }
    const variants = rule.variants ?? []
    if (!Array.isArray(variants)) {
      push(issues, scope, 'variants 必须是数组')
      continue
    }
    for (let index = 0; index < variants.length; index += 1) {
      const variant = variants[index]
      if (variant === undefined) continue
      if (typeof variant.when !== 'function') {
        push(issues, `${scope}/variant:${index}`, 'variant.when 必须是函数')
        continue
      }
      validateState(applyPresentationPatch(state, variant), `${scope}/variant:${index}`, issues)
    }
  }
}

function validateOverrides(
  base: ErrorPresentationTables['base'],
  overrides: readonly ErrorSurfaceOverride[],
  issues: ErrorPresentationIssue[],
): void {
  for (let index = 0; index < overrides.length; index += 1) {
    const override = overrides[index]
    if (override === undefined) continue
    const scope = `override:${index}:${String(override.surface)}:${String(override.code)}`
    if (!isKnownErrorCode(override.code)) {
      push(issues, scope, `override 指向未知码：${String(override.code)}`)
    }
    if (override.surface !== 'all' && !isErrorSurface(override.surface)) {
      push(issues, scope, `非法 surface：${String(override.surface)}`)
    }
    if (typeof override.reason !== 'string' || override.reason.trim() === '') {
      push(issues, scope, 'override.reason 必填（禁止无因端差异）')
    }
    if (
      override.priority !== undefined &&
      (typeof override.priority !== 'number' || !Number.isFinite(override.priority))
    ) {
      push(issues, scope, 'override.priority 必须是有限数字')
    }
    if (override.when !== undefined && typeof override.when !== 'function') {
      push(issues, scope, 'override.when 必须是函数')
    }
    const patchFields = [
      'actions',
      'page',
      'notAllowedType',
      'tags',
      'severity',
      'copy',
      'once',
    ].filter((field) => (override as unknown as Record<string, unknown>)[field] !== undefined)
    if (patchFields.length === 0) push(issues, scope, 'override 未给出任何 patch 字段（空覆写）')

    const rule = base[override.code]
    if (rule === undefined) continue
    const baseState = createPresentationState(rule)
    const surfaces: readonly (ErrorSurface | 'all')[] =
      override.surface === 'all' ? ALL_ERROR_SURFACES : [override.surface]
    for (const surface of surfaces) {
      if (surface !== 'all' && !isErrorSurface(surface)) continue
      const simulated = applyPresentationPatch(baseState, override)
      if (
        rule.locked === true &&
        presentationSemanticSignature(simulated) !== presentationSemanticSignature(baseState)
      ) {
        // locked：语义改写在运行时整条被忽略 → 不把它当生效结果校验。
        continue
      }
      validateState(
        simulated,
        `${scope}${surface === 'all' ? ' [all]' : ''}`,
        issues,
        surface === 'all' ? undefined : surface,
      )
    }
  }
}

function computeStats(
  base: ErrorPresentationTables['base'],
  overrides: readonly ErrorSurfaceOverride[],
): ErrorPresentationStats {
  const evidence: Record<EvidenceClass, number> = {
    production: 0,
    'drill-only': 0,
    reserved: 0,
    deprecated: 0,
  }
  const groups: Record<string, number> = {}
  const overridesBySurface: Record<ErrorSurface | 'all', number> = {
    web: 0,
    miniapp: 0,
    mobile: 0,
    all: 0,
  }
  let locked = 0
  let once = 0

  for (const key of Object.keys(base)) {
    const rule: ErrorPresentationRule | undefined = base[Number(key)]
    if (rule === undefined) continue
    if (isEvidenceClass(rule.evidence)) evidence[rule.evidence] += 1
    if (typeof rule.group === 'string') groups[rule.group] = (groups[rule.group] ?? 0) + 1
    if (rule.locked === true) locked += 1
    if (rule.once === true) once += 1
  }
  for (const override of overrides) {
    if (
      override.surface === 'web' ||
      override.surface === 'miniapp' ||
      override.surface === 'mobile' ||
      override.surface === 'all'
    ) {
      overridesBySurface[override.surface] += 1
    }
  }

  return {
    totalCodes: ALL_ERROR_CODES.length,
    baseRules: Object.keys(base).length,
    overrides: overrides.length,
    locked,
    once,
    evidence,
    groups,
    overridesBySurface,
  }
}

/**
 * 校验表（默认 = 真实 BASE + 三端 overrides；测试可注入自定义表）。
 * 不抛错：返回 `{ ok, issues, stats }`；`assertValidErrorPresentation` 在 `!ok` 时抛。
 */
export function validateErrorPresentation(
  tables: ErrorPresentationTables = DEFAULT_ERROR_PRESENTATION_TABLES,
): ErrorPresentationValidation {
  const issues: ErrorPresentationIssue[] = []
  validateBase(tables.base, issues)
  validateOverrides(tables.base, tables.overrides, issues)

  // D. 解析矩阵：90 码 × 3 端（默认 context）。
  for (const code of ALL_ERROR_CODES) {
    for (const surface of ALL_ERROR_SURFACES) {
      const resolution = resolveErrorPresentation({ code, surface }, tables)
      const scope = `resolved:${surface}:${code}`
      validateState(resolution, scope, issues, surface)
      if (resolution.ui !== deriveErrorUiKind(resolution.actions)) {
        push(issues, scope, `ui 与 actions 不一致：ui=${resolution.ui}`)
      }
      const rule = tables.base[code]
      if (rule === undefined) {
        if (resolution.known) push(issues, scope, 'BASE 缺规则时 known 必须为 false')
        if (resolution.source !== 'unknown-fallback') {
          push(issues, scope, '未知码必须走 unknown-fallback')
        }
        continue
      }
      if (!resolution.known) push(issues, scope, 'BASE 有规则时 known 必须为 true')
      if (resolution.known && !isEvidenceClass(resolution.evidence)) {
        push(issues, scope, `解析结果 evidence 非法：${String(resolution.evidence)}`)
      }
      if (resolution.known && !isErrorGroup(resolution.group)) {
        push(issues, scope, `解析结果 group 非法：${String(resolution.group)}`)
      }
      const expectedSource =
        resolution.appliedOverrides.length > 0
          ? 'override'
          : resolution.variantIndex !== undefined
            ? 'variant'
            : 'base'
      if (resolution.source !== expectedSource) {
        push(issues, scope, `source=${resolution.source} 与轨迹不一致（应为 ${expectedSource}）`)
      }
      if (
        resolution.variantIndex !== undefined &&
        resolution.variantIndex >= (rule.variants ?? []).length
      ) {
        push(issues, scope, `variantIndex 越界：${resolution.variantIndex}`)
      }
      const lastApplied = resolution.appliedOverrides[resolution.appliedOverrides.length - 1]
      if (resolution.priority !== (lastApplied?.priority ?? 0)) {
        push(issues, scope, 'priority 必须等于最后一条生效 override 的 priority（无则 0）')
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues: Object.freeze(issues),
    stats: computeStats(tables.base, tables.overrides),
  }
}

/** 校验失败时抛出（错误信息含全部 issue；供测试 / CI / 构建脚本使用）。 */
export function assertValidErrorPresentation(
  tables: ErrorPresentationTables = DEFAULT_ERROR_PRESENTATION_TABLES,
): void {
  const { ok, issues } = validateErrorPresentation(tables)
  if (ok) return
  const lines = issues.map((issue) => `  - [${issue.scope}] ${issue.message}`)
  throw new Error(
    `@walnut/error-presentation 表校验失败（${issues.length} 条）：\n${lines.join('\n')}`,
  )
}
