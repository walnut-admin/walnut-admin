/**
 * BASE → variant → override 的 patch 合并原语（resolver 与 validator 共用）。
 *
 * 合并语义（唯一约定，README §3 同步）：
 * - `actions` / `tags`：**整体替换**；
 * - `page` / `notAllowedType`：字符串 = 设置；`null` = 清除；缺省 = 保持；
 * - `copy`：**浅合并**（只覆盖给出的键；`undefined` 不覆盖）；
 * - `severity` / `once`：缺省 = 保持。
 */

import type {
  ErrorAction,
  ErrorNotAllowedReason,
  ErrorPageId,
  ErrorPresentationCopy,
  ErrorPresentationPatch,
  ErrorPresentationRule,
  ErrorSeverity,
  ErrorTag,
} from './types'
import { isSemanticErrorAction } from './vocabulary'

/** 合并 / 解析过程中的工作态（无方法、无状态；调用方持有并替换）。 */
export interface PresentationState {
  readonly actions: readonly ErrorAction[]
  readonly page?: ErrorPageId
  readonly notAllowedType?: ErrorNotAllowedReason
  readonly tags: readonly ErrorTag[]
  readonly severity: ErrorSeverity
  readonly copy: ErrorPresentationCopy
  readonly once: boolean
}

/** 从 BASE 规则初始化工作态（浅拷贝数组，不修改规则）。 */
export function createPresentationState(rule: ErrorPresentationRule): PresentationState {
  return {
    actions: rule.actions,
    ...(rule.page === undefined ? {} : { page: rule.page }),
    ...(rule.notAllowedType === undefined ? {} : { notAllowedType: rule.notAllowedType }),
    tags: rule.tags ?? [],
    severity: rule.severity,
    copy: rule.copy ?? {},
    once: rule.once === true,
  }
}

/** 浅合并 copy：只覆盖给出（非 undefined）的键；不修改入参。 */
export function mergePresentationCopy(
  base: ErrorPresentationCopy,
  patch: ErrorPresentationCopy | undefined,
): ErrorPresentationCopy {
  if (patch === undefined) return base
  const titleKey = patch.titleKey ?? base.titleKey
  const messageKey = patch.messageKey ?? base.messageKey
  const fallbackTitle = patch.fallbackTitle ?? base.fallbackTitle
  const fallbackMessage = patch.fallbackMessage ?? base.fallbackMessage
  return {
    ...(titleKey === undefined ? {} : { titleKey }),
    ...(messageKey === undefined ? {} : { messageKey }),
    ...(fallbackTitle === undefined ? {} : { fallbackTitle }),
    ...(fallbackMessage === undefined ? {} : { fallbackMessage }),
  }
}

/** 应用一个 patch，返回新状态（不修改入参）。 */
export function applyPresentationPatch(
  state: PresentationState,
  patch: ErrorPresentationPatch,
): PresentationState {
  return {
    actions: patch.actions ?? state.actions,
    page: patch.page === null ? undefined : (patch.page ?? state.page),
    notAllowedType:
      patch.notAllowedType === null ? undefined : (patch.notAllowedType ?? state.notAllowedType),
    tags: patch.tags ?? state.tags,
    severity: patch.severity ?? state.severity,
    copy: mergePresentationCopy(state.copy, patch.copy),
    once: patch.once ?? state.once,
  }
}

/**
 * 「语义签名」：locked 判定用。锁定码的 override 只能改 copy / severity / 呈现通道，
 * 不得让这份签名变化（语义动作集合、page、notAllowedType、tags 集合、once）。
 */
export function presentationSemanticSignature(state: PresentationState): string {
  const semanticActions = state.actions.filter(isSemanticErrorAction).slice().sort()
  return JSON.stringify({
    semanticActions,
    page: state.page ?? null,
    notAllowedType: state.notAllowedType ?? null,
    tags: state.tags.slice().sort(),
    once: state.once,
  })
}
