/**
 * `resolveErrorPresentation` —— 纯函数 resolver（不可变、确定性、显式优先级 / 锁定）。
 * 顺序：BASE → 首个命中的 variant → surface override（priority 升序稳定）→ locked 语义拦截 → 冻结结果。
 * locked 只拦「会改语义」的 override（语义动作 / page / notAllowedType / tags / once）；
 * copy / severity / toast↔inline↔silent↔log-only 的通道改写仍允许；被拦的记 `blockedOverrides`。
 * 确定性：不读时间 / 随机 / 模块状态；不修改 meta / tables；谓词必须是纯函数且 total。
 * 完整规则 / patch 语义 / unknown fallback 见 README §3。
 */

import type {
  ErrorAction,
  ErrorMatchContext,
  ErrorOverrideTrace,
  ErrorPresentationContext,
  ErrorPresentationTables,
  ErrorResolution,
  ErrorResolutionInput,
  ErrorResolutionSource,
  ErrorSurfaceOverride,
  ErrorTag,
} from './types'
import { ERROR_PRESENTATION_BASE } from './base'
import { deepFreeze } from './freeze'
import { ERROR_PRESENTATION_OVERRIDES } from './overrides'
import {
  applyPresentationPatch,
  createPresentationState,
  presentationSemanticSignature,
} from './patch'
import { deriveErrorUiKind } from './vocabulary'

/** 默认表：BASE(90) + 三端 override 的扁平表。只读（深冻结）。 */
export const DEFAULT_ERROR_PRESENTATION_TABLES: ErrorPresentationTables = deepFreeze({
  base: ERROR_PRESENTATION_BASE,
  overrides: ERROR_PRESENTATION_OVERRIDES,
})

/** 组装未知码的安全 fallback：web → toast，native → inline；不登录、不清态、不重试。 */
function buildUnknownFallback(
  code: number,
  surface: ErrorResolutionInput['surface'],
): ErrorResolution {
  const web = surface === 'web'
  const actions: readonly ErrorAction[] = web ? ['toast'] : ['inline']
  return deepFreeze({
    code,
    surface,
    known: false,
    ui: deriveErrorUiKind(actions),
    actions,
    severity: 'error',
    tags: ['unknown-code'] as readonly ErrorTag[],
    copy: {
      messageKey: 'errors.unknown.message',
      fallbackMessage: '操作失败，请稍后重试。',
    },
    evidence: 'unknown',
    group: 'unknown',
    once: false,
    locked: true,
    source: 'unknown-fallback',
    appliedOverrides: [],
    blockedOverrides: [],
    priority: 0,
  })
}

/** 组装谓词上下文（`stage` 规范化：缺省 `response`）。 */
function buildMatchContext(
  code: number,
  surface: ErrorResolutionInput['surface'],
  context: ErrorPresentationContext | undefined,
): ErrorMatchContext {
  const stage = context?.stage ?? 'response'
  const meta = context?.meta
  return {
    code,
    surface,
    stage,
    ...(meta === undefined ? {} : { meta }),
  }
}

interface SelectedOverride {
  readonly override: ErrorSurfaceOverride
  readonly index: number
  readonly priority: number
}

/**
 * 解析一个 `(code, surface, context)` 的错误表现。**纯函数**：同输入同输出，返回对象与数组全部冻结。
 * 例：`resolveErrorPresentation({ code: 40607, surface: 'miniapp' })` → `page: 'device-blocked'`。
 */
export function resolveErrorPresentation(
  input: ErrorResolutionInput,
  tables: ErrorPresentationTables = DEFAULT_ERROR_PRESENTATION_TABLES,
): ErrorResolution {
  const { code, surface } = input
  const rule = tables.base[code]

  if (rule === undefined) return buildUnknownFallback(code, surface)

  const match = buildMatchContext(code, surface, input.context)
  const locked = rule.locked === true
  let state = createPresentationState(rule)

  // ② variant：按声明顺序，第一个命中生效（只此一个）。
  let variantIndex: number | undefined
  const variants = rule.variants ?? []
  for (let index = 0; index < variants.length; index += 1) {
    const variant = variants[index]
    if (variant === undefined) continue
    if (typeof variant.when === 'function' && variant.when(match) === true) {
      state = applyPresentationPatch(state, variant)
      variantIndex = index
      break
    }
  }

  // ③ override：过滤 → (priority asc, 声明顺序) 稳定排序 → 逐条 patch。
  const selected: SelectedOverride[] = []
  for (let index = 0; index < tables.overrides.length; index += 1) {
    const override = tables.overrides[index]
    if (override === undefined) continue
    if (override.code !== code) continue
    if (override.surface !== surface && override.surface !== 'all') continue
    if (override.when !== undefined) {
      // 未校验的自定义表可能把 when 写成非函数：不抛错，按「不命中」处理（validate 会单独报 issue）。
      if (typeof override.when !== 'function' || override.when(match) !== true) continue
    }
    selected.push({ override, index, priority: override.priority ?? 0 })
  }
  selected.sort((a, b) => a.priority - b.priority || a.index - b.index)

  const appliedOverrides: ErrorOverrideTrace[] = []
  const blockedOverrides: ErrorOverrideTrace[] = []
  let priority = 0

  for (const { override, priority: overridePriority } of selected) {
    const candidate = applyPresentationPatch(state, override)
    if (
      locked &&
      presentationSemanticSignature(candidate) !== presentationSemanticSignature(state)
    ) {
      blockedOverrides.push({
        reason: override.reason,
        surface: override.surface,
        priority: overridePriority,
        applied: false,
        blockedByLocked: true,
      })
      continue
    }
    state = candidate
    priority = overridePriority
    appliedOverrides.push({
      reason: override.reason,
      surface: override.surface,
      priority: overridePriority,
      applied: true,
      blockedByLocked: false,
    })
  }

  let source: ErrorResolutionSource = 'base'
  if (appliedOverrides.length > 0) source = 'override'
  else if (variantIndex !== undefined) source = 'variant'

  const resolution: ErrorResolution = {
    code,
    surface,
    known: true,
    ui: deriveErrorUiKind(state.actions),
    actions: state.actions,
    severity: state.severity,
    ...(state.page === undefined ? {} : { page: state.page }),
    ...(state.notAllowedType === undefined ? {} : { notAllowedType: state.notAllowedType }),
    tags: state.tags,
    copy: state.copy,
    evidence: rule.evidence,
    group: rule.group,
    once: state.once,
    locked,
    source,
    ...(variantIndex === undefined ? {} : { variantIndex }),
    appliedOverrides,
    blockedOverrides,
    priority,
  }

  return deepFreeze(resolution)
}
