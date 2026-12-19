/**
 * `@walnut/auth-sdk` 包入口（公共 API）。
 * 纯 TS / 端口注入：无 Vue / Pinia / router / i18n / axios / wx / DOM / Node 内置。
 * 密钥 / 会话编排在 core；传输、存储、加密、锁由宿主 adapter 注入（见 README）。
 */
export { createAuthClient } from './auth-client'
export type {
  AuthClient,
  AuthClientOptions,
  AuthClientPolicy,
  CommitAuthResponseOptions,
  RefreshOptions,
  RestoreOptions,
  SessionRestoreResult,
} from './auth-client'

export { createNoopLock, isRotateRaceError } from './ports'
export type {
  AuthStoragePort,
  ClockPort,
  RefreshFailureClassifier,
  RefreshLockPort,
  RefreshTransportPort,
  SessionPersistencePort,
  SignMaterialProvider,
} from './ports'

export { toSessionPort } from './session-port'
export type {
  AuthClientAsSessionPort,
  AuthSessionPort,
  AuthSessionPortCredentials,
  SessionPortOverrides,
} from './session-port'

export {
  buildAuthSessionView,
  decodeJwtPayload,
  isAccessTokenUsable,
  isSafeCredentialString,
  isSessionRecordForClientType,
  mergeAuthSessionRecord,
} from './session-record'
export type { MergeAuthSessionOptions } from './session-record'

export {
  createSignMaterialCoordinator,
  isSignMaterialUsable,
  SignMaterialInvalidatedError,
} from './sign-material'
export type { SignMaterialCoordinator, SignMaterialCoordinatorOptions } from './sign-material'

export { createSingleFlight } from './singleflight'
export type { SingleFlight } from './singleflight'

export { createStepUpTracker } from './step-up'
export type {
  StepUpRecord,
  StepUpSessionLike,
  StepUpTracker,
  StepUpTrackerOptions,
} from './step-up'

export { AuthSessionError } from './types'
export type {
  AuthCredentials,
  AuthEvent,
  AuthResponsePayload,
  AuthSessionErrorCode,
  AuthSessionRecord,
  AuthSessionView,
  AuthSnapshot,
  AuthStatus,
  EnsureSignMaterialOptions,
  SessionCommitMode,
  SessionEndReason,
  SignMaterial,
} from './types'
