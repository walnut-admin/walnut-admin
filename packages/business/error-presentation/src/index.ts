/**
 * `@walnut/error-presentation` 公共入口（也支持子路径：`@walnut/error-presentation/base` 等）。
 *
 * 纯数据 + 纯函数：88 码表现表 / 三端 override / session-end notice / resolver / 校验辅助。
 * 只依赖 `@walnut/contract`；不 import UI / 路由 / store / SDK / request / 网络。
 */

export { ERROR_PRESENTATION_BASE } from './base'
export {
  ERROR_PRESENTATION_OVERRIDES,
  MINIAPP_PRESENTATION_OVERRIDES,
  MOBILE_PRESENTATION_OVERRIDES,
  NATIVE_INLINE_CODES,
  WEB_PRESENTATION_OVERRIDES,
} from './overrides'
export { DEFAULT_ERROR_PRESENTATION_TABLES, resolveErrorPresentation } from './resolve'
export type { SessionEndKind, SessionEndNotice, SessionEndReasonId } from './session-end'
export {
  ALL_SESSION_END_KINDS,
  ALL_SESSION_END_REASON_IDS,
  describeSessionEndNotice,
  SESSION_END_CODES,
  SESSION_END_NOTICES,
} from './session-end'
export {
  getTerminalAuthErrorMessage,
  RT_REUSE_DETECTED_MESSAGE,
  SESSION_ENDED_MESSAGE,
  SESSION_KEY_REVOKED_MESSAGE,
} from './terminal-copy'
export type {
  ErrorCode,
  ErrorMatchContext,
  ErrorOverrideTrace,
  ErrorPresentation,
  ErrorPresentationContext,
  ErrorPresentationCopy,
  ErrorPresentationMatcher,
  ErrorPresentationPatch,
  ErrorPresentationRule,
  ErrorPresentationTables,
  ErrorPresentationVariant,
  ErrorResolution,
  ErrorResolutionInput,
  ErrorResolutionSource,
  ErrorSurfaceOverride,
} from './types'
export type {
  ErrorPresentationIssue,
  ErrorPresentationStats,
  ErrorPresentationValidation,
} from './validate'
export {
  assertValidErrorPresentation,
  containsSensitiveCopyLeak,
  COPY_KEY_PATTERN,
  validateErrorPresentation,
} from './validate'
export {
  ALL_ERROR_ACTIONS,
  ALL_ERROR_CODES,
  ALL_ERROR_GROUPS,
  ALL_ERROR_NOT_ALLOWED_REASONS,
  ALL_ERROR_PAGES,
  ALL_ERROR_SEVERITIES,
  ALL_ERROR_STAGES,
  ALL_ERROR_SURFACES,
  ALL_ERROR_TAGS,
  ALL_ERROR_UI_KINDS,
  ALL_EVIDENCE_CLASSES,
  deriveErrorUiKind,
  ERROR_PRIMARY_ACTIONS,
  ERROR_SEMANTIC_ACTIONS,
  isErrorAction,
  isErrorGroup,
  isErrorNotAllowedReason,
  isErrorPageId,
  isErrorPrimaryAction,
  isErrorSeverity,
  isErrorStage,
  isErrorSurface,
  isErrorTag,
  isErrorUiKind,
  isEvidenceClass,
  isKnownErrorCode,
  isSemanticErrorAction,
  isSessionEndRevokeReason,
  SESSION_END_REVOKE_REASONS,
} from './vocabulary'
export type {
  ErrorAction,
  ErrorGroup,
  ErrorNotAllowedReason,
  ErrorPageId,
  ErrorSeverity,
  ErrorStage,
  ErrorSurface,
  ErrorTag,
  ErrorUiKind,
  EvidenceClass,
  SessionEndRevokeReason,
} from './vocabulary'
