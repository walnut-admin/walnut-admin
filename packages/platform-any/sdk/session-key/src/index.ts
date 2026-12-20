/**
 * `@walnut/session-key-sdk` 根入口：会话 P-256 密钥生命周期 + Sign v3 请求签名核心（无 HTTP / 无平台依赖）。
 * 共享 canonical / 信封 / PoP 原文来自 `@walnut/sign-sdk/protocol`；P-256 原语经注入的
 * `P256Provider`（或自定义 `SessionKeyCryptoPort`）提供。
 * 不拥有：登录 / OPAQUE / CAP / MFA / 刷新 / 会话状态机、HTTP 重试 / code-policy、
 * 响应签（仍 HMAC v2）、设备 RSA / R2-B、UI。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export {
  isAmbiguousSessionKeyFailure,
  isSessionKeyError,
  sanitizeSessionKeyReason,
  SessionKeyError,
  sessionKeyErrorFromUnknown,
} from './errors'
export type { SessionKeyErrorCode, SessionKeyErrorInit, SessionKeyOperation } from './errors'
export {
  createSessionKeyManager,
  DEFAULT_SESSION_KEY_CHALLENGE_RETRIES,
  DEFAULT_SESSION_KEY_RECORD_TTL_MS,
} from './manager'
export { createMemorySessionKeyStore } from './memory-store'
export { createP256CryptoPort } from './p256-port'
export {
  readPendingRotation,
  toSessionKeyLogView,
  toSessionKeyPublicRecord,
  validateStoredSessionKey,
} from './record'
export type {
  PendingSessionKeyRotation,
  SessionKeyAlg,
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyCryptoPort,
  SessionKeyEnsureResult,
  SessionKeyLocalState,
  SessionKeyLockPort,
  SessionKeyLoggerPort,
  SessionKeyLogView,
  SessionKeyManager,
  SessionKeyManagerOptions,
  SessionKeyP256KeyPair,
  SessionKeyP256Provider,
  SessionKeyPublicRecord,
  SessionKeyPurpose,
  SessionKeyReconcileResult,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyRevokeResult,
  SessionKeyRotateRequest,
  SessionKeyRotateResponse,
  SessionKeyRotateResult,
  SessionKeyServerState,
  SessionKeySignedHeaders,
  SessionKeySigner,
  SessionKeySignerOptions,
  SessionKeySignInput,
  SessionKeySignVersions,
  SessionKeyStatus,
  SessionKeyStatusKey,
  SessionKeyStatusRegistration,
  SessionKeyStorePort,
  SessionKeyStoreWriteResult,
  SessionKeyTelemetryEvent,
  SessionKeyTelemetryPort,
  SessionKeyTransportPort,
  SignV3Mode,
  SignVersion,
  StoredSessionKey,
} from './types'
