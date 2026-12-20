/**
 * `@walnut/session-key-sdk` 核心：会话 P-256 密钥生命周期状态机 + v3 请求签名。
 *
 * 无 HTTP / 无平台 API / 无业务码策略：本地记录是缓存，服务端 status / 错误码才是权威；
 * canonical / 信封 / PoP 原文全部来自 `@walnut/sign-sdk/protocol`（不复制）；`material` 句柄
 * 只在 crypto port 与记录之间流动，不序列化 / 不打印 / 不进 telemetry。
 * 同 sid 的 ensure / rotate / revoke / reconcile 串行、并发 ensure 单飞；跨标签靠 adapter 的
 * `locks` + 存储 CAS（先单实例语义）。状态机：none → pending → active；active → +rotation → active。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

import type { SignableRequestV3 } from '@walnut/sign-sdk/protocol'
import type { SessionKeyOperation } from './errors'
import type {
  PendingSessionKeyRotation,
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyCryptoPort,
  SessionKeyEnsureResult,
  SessionKeyManager,
  SessionKeyManagerOptions,
  SessionKeyPublicRecord,
  SessionKeyReconcileResult,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyRevokeResult,
  SessionKeyRotateRequest,
  SessionKeyRotateResponse,
  SessionKeyRotateResult,
  SessionKeySignedHeaders,
  SessionKeySigner,
  SessionKeySignerOptions,
  SessionKeySignInput,
  SessionKeyStatus,
  SessionKeyStatusKey,
  SessionKeyTelemetryEvent,
  StoredSessionKey,
} from './types'
import {
  buildSessionKeyPopRaw,
  buildSignV3RequestHeaders,
  isSignV3Kid,
  isSignV3Nonce,
  isSignV3Sid,
  isSignV3Signature,
  parseSignV3Envelope,
  prepareSignV3Request,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
  SIGN_V3_ALG,
  SIGN_V3_ROTATE_GRACE_MS,
  SIGN_V3_SHA256_HEX_PATTERN,
} from '@walnut/sign-sdk/protocol'
import { bytesToBase64Url, bytesToHex } from './bytes'
import {
  isAmbiguousSessionKeyFailure,
  isSessionKeyError,
  SessionKeyError,
  sessionKeyErrorFromUnknown,
} from './errors'
import { createP256CryptoPort } from './p256-port'
import {
  promotePendingRotation,
  readPendingRotation,
  toSessionKeyLogView,
  toSessionKeyPublicRecord,
  validateStoredSessionKey,
  withoutPendingRotation,
} from './record'

/** 本地 `expiresAt` 仅 GC 提示；默认 30 天（服务端会话 TTL 才是权威）。 */
export const DEFAULT_SESSION_KEY_RECORD_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 40128 默认重取 challenge 次数（= 最多 2 次尝试）。 */
export const DEFAULT_SESSION_KEY_CHALLENGE_RETRIES = 1
const MAX_CHALLENGE_RETRIES = 3
const DEFAULT_LOG_MESSAGE = '[session-key] operation failed'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function looksLikeBytes(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array ||
    (ArrayBuffer.isView(value) &&
      (value as { BYTES_PER_ELEMENT?: unknown }).BYTES_PER_ELEMENT === 1)
  )
}

function assertSid(sid: unknown, operation: SessionKeyOperation): asserts sid is string {
  if (typeof sid !== 'string' || !isSignV3Sid(sid)) {
    throw new SessionKeyError('invalid-input', '[session-key] sid must be 32 lowercase hex chars', {
      operation,
      reason: 'invalid-sid',
    })
  }
}

function invalidInput(
  operation: SessionKeyOperation,
  reason: string,
  message = '[session-key] invalid input',
): SessionKeyError {
  return new SessionKeyError('invalid-input', message, { operation, reason })
}

function sessionRevokedError(operation: SessionKeyOperation, reason: string): SessionKeyError {
  return new SessionKeyError(
    'session-revoked',
    '[session-key] session key was revoked; a new login is required',
    { operation, reason, retryable: false },
  )
}

/* -------------------------------------------------------------------------- */
/* 响应 / 记录形状校验（服务端返回的 JSON 不可信；异常 → server-error）           */
/* -------------------------------------------------------------------------- */

function invalidResponse(operation: SessionKeyOperation, reason: string): SessionKeyError {
  return new SessionKeyError('server-error', '[session-key] invalid response from transport', {
    operation,
    reason,
    retryable: false,
  })
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function validateStatusResponse(raw: unknown, operation: SessionKeyOperation): SessionKeyStatus {
  if (
    !isRecord(raw) ||
    !isRecord(raw.key) ||
    !isRecord(raw.registration) ||
    !isRecord(raw.signVersions)
  ) {
    throw invalidResponse(operation, 'invalid-status-response')
  }
  const state = raw.key.state
  if (state !== 'none' && state !== 'active' && state !== 'revoked') {
    throw invalidResponse(operation, 'invalid-status-response')
  }
  const key: SessionKeyStatusKey = {
    state,
    activeKid: stringOrNull(raw.key.activeKid),
    alg: stringOrNull(raw.key.alg),
    registeredAt: numberOrNull(raw.key.registeredAt),
    previousKid: stringOrNull(raw.key.previousKid),
    previousRetireAt: numberOrNull(raw.key.previousRetireAt),
  }
  if (
    typeof raw.registration.allowed !== 'boolean' ||
    typeof raw.registration.reason !== 'string'
  ) {
    throw invalidResponse(operation, 'invalid-status-response')
  }
  const mode = raw.signVersions.mode
  if (mode !== 'off' && mode !== 'observe' && mode !== 'prefer' && mode !== 'required') {
    throw invalidResponse(operation, 'invalid-status-response')
  }
  if (
    !Array.isArray(raw.signVersions.accepted) ||
    raw.signVersions.accepted.some((value) => value !== 2 && value !== 3) ||
    (raw.signVersions.recommended !== 2 && raw.signVersions.recommended !== 3) ||
    typeof raw.signVersions.required !== 'boolean'
  ) {
    throw invalidResponse(operation, 'invalid-status-response')
  }
  return {
    key,
    registration: { allowed: raw.registration.allowed, reason: raw.registration.reason },
    signVersions: {
      mode,
      accepted: [...raw.signVersions.accepted] as (2 | 3)[],
      recommended: raw.signVersions.recommended,
      required: raw.signVersions.required,
    },
  }
}

function validateChallengeResponse(
  raw: unknown,
  expected: { purpose: 'register' | 'rotate'; sid: string },
  operation: SessionKeyOperation,
): SessionKeyChallengeResponse {
  if (!isRecord(raw)) throw invalidResponse(operation, 'invalid-challenge-response')
  if (
    raw.purpose !== expected.purpose ||
    raw.sid !== expected.sid ||
    typeof raw.challengeId !== 'string' ||
    raw.challengeId.length === 0 ||
    typeof raw.challenge !== 'string' ||
    raw.challenge.length === 0 ||
    typeof raw.userId !== 'string' ||
    raw.userId.length === 0 ||
    typeof raw.deviceId !== 'string' ||
    raw.deviceId.length === 0 ||
    typeof raw.issuedAt !== 'number' ||
    !Number.isSafeInteger(raw.issuedAt) ||
    typeof raw.expiresAt !== 'number' ||
    !Number.isSafeInteger(raw.expiresAt)
  ) {
    throw invalidResponse(operation, 'invalid-challenge-response')
  }
  const purpose = raw.purpose as 'register' | 'rotate'
  return {
    challengeId: raw.challengeId,
    challenge: raw.challenge,
    purpose,
    sid: raw.sid,
    userId: raw.userId,
    deviceId: raw.deviceId,
    issuedAt: raw.issuedAt,
    expiresAt: raw.expiresAt,
  }
}

function validateRegisterResponse(
  raw: unknown,
  expected: { sid: string; kid: string },
  operation: SessionKeyOperation,
): SessionKeyRegisterResponse {
  if (!isRecord(raw) || raw.kid !== expected.kid) {
    throw invalidResponse(operation, 'invalid-register-response')
  }
  if (raw.sid !== undefined && raw.sid !== expected.sid) {
    throw invalidResponse(operation, 'invalid-register-response')
  }
  if (raw.alg !== undefined && raw.alg !== SIGN_V3_ALG) {
    throw invalidResponse(operation, 'invalid-register-response')
  }
  if (raw.state !== undefined && raw.state !== 'active') {
    throw invalidResponse(operation, 'invalid-register-response')
  }
  return raw as unknown as SessionKeyRegisterResponse
}

function validateRotateResponse(
  raw: unknown,
  expected: { activeKid: string; previousKid: string },
  operation: SessionKeyOperation,
  fallbackRetireAt: number,
): SessionKeyRotateResponse {
  if (!isRecord(raw) || raw.activeKid !== expected.activeKid) {
    throw invalidResponse(operation, 'invalid-rotate-response')
  }
  if (raw.previousKid !== undefined && raw.previousKid !== expected.previousKid) {
    throw invalidResponse(operation, 'invalid-rotate-response')
  }
  return {
    activeKid: raw.activeKid,
    previousKid: expected.previousKid,
    previousRetireAt:
      typeof raw.previousRetireAt === 'number' && Number.isFinite(raw.previousRetireAt)
        ? raw.previousRetireAt
        : fallbackRetireAt,
  }
}

/* -------------------------------------------------------------------------- */
/* 工厂                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建会话密钥管理器（唯一入口）：注入 `provider | crypto`、`store`、`transport` 与可选
 * 时钟 / CSPRNG / 锁 / telemetry / logger。用法示例见 README「快速开始」。
 */
export function createSessionKeyManager(options: SessionKeyManagerOptions): SessionKeyManager {
  if (!isRecord(options)) throw invalidInput('ensure', 'invalid-options')
  const { store, transport } = options
  if (
    !isRecord(store) ||
    typeof store.load !== 'function' ||
    typeof store.saveIfAbsent !== 'function' ||
    typeof store.replace !== 'function' ||
    typeof store.delete !== 'function' ||
    typeof store.listSids !== 'function'
  ) {
    throw invalidInput('ensure', 'invalid-store', '[session-key] store port is incomplete')
  }
  if (
    !isRecord(transport) ||
    typeof transport.challenge !== 'function' ||
    typeof transport.register !== 'function' ||
    typeof transport.rotate !== 'function' ||
    typeof transport.revoke !== 'function' ||
    typeof transport.status !== 'function'
  ) {
    throw invalidInput('ensure', 'invalid-transport', '[session-key] transport port is incomplete')
  }
  if (options.provider !== undefined && options.crypto !== undefined) {
    throw invalidInput(
      'ensure',
      'ambiguous-crypto-port',
      '[session-key] pass either provider or crypto, not both',
    )
  }
  let cryptoPort: SessionKeyCryptoPort
  if (options.crypto !== undefined) {
    if (
      !isRecord(options.crypto) ||
      typeof options.crypto.generate !== 'function' ||
      typeof options.crypto.sign !== 'function'
    ) {
      throw invalidInput('ensure', 'invalid-crypto-port', '[session-key] crypto port is incomplete')
    }
    cryptoPort = options.crypto
  } else if (options.provider !== undefined) {
    cryptoPort = createP256CryptoPort(options.provider)
  } else {
    throw invalidInput(
      'ensure',
      'missing-crypto-port',
      '[session-key] provider or crypto port is required',
    )
  }

  const now = options.now ?? Date.now
  if (typeof now !== 'function') throw invalidInput('ensure', 'invalid-clock')
  if (options.randomBytes !== undefined && typeof options.randomBytes !== 'function') {
    throw invalidInput('ensure', 'invalid-random')
  }
  if (options.nonce !== undefined && typeof options.nonce !== 'function') {
    throw invalidInput('ensure', 'invalid-nonce')
  }
  if (options.locks !== undefined && typeof options.locks.runExclusive !== 'function') {
    throw invalidInput('ensure', 'invalid-locks')
  }
  const recordTtlMs = options.recordTtlMs ?? DEFAULT_SESSION_KEY_RECORD_TTL_MS
  if (!Number.isSafeInteger(recordTtlMs) || recordTtlMs <= 0) {
    throw invalidInput('ensure', 'invalid-record-ttl')
  }
  const challengeRetries = options.challengeRetries ?? DEFAULT_SESSION_KEY_CHALLENGE_RETRIES
  if (
    !Number.isInteger(challengeRetries) ||
    challengeRetries < 0 ||
    challengeRetries > MAX_CHALLENGE_RETRIES
  ) {
    throw invalidInput('ensure', 'invalid-challenge-retries')
  }
  const locks = options.locks
  const telemetry = options.telemetry
  const logger = options.logger

  /* ------------------------------ 内存状态 ------------------------------ */

  const inflight = new Map<string, Promise<unknown>>()
  const generations = new Map<string, number>()
  /** 本实例撤销过的 sid（阻止同实例再 ensure / sign）；`clear` 会移除。 */
  const revokedSids = new Set<string>()
  const tails = new Map<string, Promise<void>>()

  function generationOf(sid: string): number {
    return generations.get(sid) ?? 0
  }

  function bumpGeneration(sid: string): void {
    generations.set(sid, generationOf(sid) + 1)
  }

  function assertGeneration(sid: string, generation: number, operation: SessionKeyOperation): void {
    if (generationOf(sid) !== generation) {
      throw new SessionKeyError(
        'session-changed',
        '[session-key] session changed while the operation was in flight',
        { operation, reason: 'session-changed', retryable: false },
      )
    }
  }

  /* ------------------------------ 单飞 / 串行 ------------------------------ */

  function singleFlight<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = inflight.get(key) as Promise<T> | undefined
    if (existing !== undefined) return existing
    const promise = Promise.resolve()
      .then(task)
      .then(
        (value) => {
          if (inflight.get(key) === promise) inflight.delete(key)
          return value
        },
        (error: unknown) => {
          if (inflight.get(key) === promise) inflight.delete(key)
          throw error
        },
      )
    inflight.set(key, promise)
    return promise
  }

  /** 同 sid 的变更操作串行（单实例语义）；跨标签靠 locks + 存储 CAS。 */
  function withSidLock<T>(sid: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(sid) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(
      () => gate,
      () => gate,
    )
    tails.set(sid, tail)
    return previous
      .catch(() => undefined)
      .then(task)
      .finally(() => {
        release()
        if (tails.get(sid) === tail) tails.delete(sid)
      })
  }

  function withOptionalLock<T>(
    sid: string,
    operation: SessionKeyOperation,
    task: () => Promise<T>,
  ): Promise<T> {
    if (locks === undefined) return task()
    return (async () => {
      try {
        return await locks.runExclusive(`walnut:session-key:${sid}`, task)
      } catch (error) {
        if (isSessionKeyError(error)) throw error
        throw new SessionKeyError('lock-unavailable', '[session-key] cross-instance lock failed', {
          operation,
          reason: 'lock-failed',
          retryable: true,
          cause: error,
        })
      }
    })()
  }

  /* ------------------------------ 观测 ------------------------------ */

  function emit(event: SessionKeyTelemetryEvent): void {
    if (telemetry === undefined || typeof telemetry.onEvent !== 'function') return
    try {
      telemetry.onEvent(event)
    } catch {
      // 指标 / 审计绝不影响主流程
    }
  }

  function log(
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    if (logger === undefined) return
    const fn = logger[level]
    if (typeof fn !== 'function') return
    try {
      fn.call(logger, message, meta)
    } catch {
      // 日志失败不影响主流程
    }
  }

  async function observed<T>(
    operation: SessionKeyOperation,
    task: () => Promise<T>,
    describe?: (result: T) => Partial<SessionKeyTelemetryEvent>,
  ): Promise<T> {
    const startedAt = Date.now()
    try {
      const result = await task()
      emit({
        operation,
        outcome: 'success',
        durationMs: Date.now() - startedAt,
        ...(describe === undefined ? {} : describe(result)),
      })
      return result
    } catch (error) {
      const normalized = isSessionKeyError(error) ? error : null
      const event: SessionKeyTelemetryEvent = {
        operation,
        outcome: 'failure',
        durationMs: Date.now() - startedAt,
        ...(normalized === null
          ? { code: 'server-error' as const }
          : {
              code: normalized.code,
              ...(normalized.serverCode === undefined ? {} : { serverCode: normalized.serverCode }),
              ...(normalized.reason === undefined ? {} : { reason: normalized.reason }),
            }),
      }
      emit(event)
      if (normalized !== null && normalized.code !== 'session-changed') {
        log('warn', DEFAULT_LOG_MESSAGE, {
          operation,
          code: normalized.code,
          ...(normalized.serverCode === undefined ? {} : { serverCode: normalized.serverCode }),
          ...(normalized.reason === undefined ? {} : { reason: normalized.reason }),
        })
      }
      throw error
    }
  }

  /* ------------------------------ 端口包装 ------------------------------ */

  function storeError(error: unknown, operation: SessionKeyOperation): SessionKeyError {
    if (isSessionKeyError(error)) return error
    return new SessionKeyError('store-unavailable', '[session-key] session key store failed', {
      operation,
      reason: 'store-failed',
      retryable: true,
      cause: error,
    })
  }

  async function loadRecord(
    sid: string,
    operation: SessionKeyOperation,
  ): Promise<StoredSessionKey | null> {
    try {
      return await store.load(sid)
    } catch (error) {
      throw storeError(error, operation)
    }
  }

  async function saveIfAbsentRecord(
    record: StoredSessionKey,
    operation: SessionKeyOperation,
  ): Promise<{ record: StoredSessionKey; created: boolean }> {
    try {
      const result = await store.saveIfAbsent(record)
      if (
        result === null ||
        typeof result !== 'object' ||
        result.record === null ||
        typeof result.record !== 'object'
      ) {
        throw invalidResponse(operation, 'invalid-store-write-result')
      }
      return result
    } catch (error) {
      throw storeError(error, operation)
    }
  }

  async function replaceRecord(
    expectedKid: string,
    next: StoredSessionKey,
    operation: SessionKeyOperation,
  ): Promise<boolean> {
    try {
      return await store.replace(expectedKid, next)
    } catch (error) {
      throw storeError(error, operation)
    }
  }

  async function deleteRecord(sid: string, operation: SessionKeyOperation): Promise<void> {
    try {
      await store.delete(sid)
    } catch (error) {
      throw storeError(error, operation)
    }
  }

  async function callStatus(operation: SessionKeyOperation): Promise<SessionKeyStatus> {
    let raw: unknown
    try {
      raw = await transport.status()
    } catch (error) {
      throw sessionKeyErrorFromUnknown(error, operation)
    }
    return validateStatusResponse(raw, operation)
  }

  async function callChallenge(
    input: SessionKeyChallengeRequest,
    expectedSid: string,
    operation: SessionKeyOperation,
  ): Promise<SessionKeyChallengeResponse> {
    let raw: unknown
    try {
      raw = await transport.challenge(input)
    } catch (error) {
      throw sessionKeyErrorFromUnknown(error, operation)
    }
    return validateChallengeResponse(raw, { purpose: input.purpose, sid: expectedSid }, operation)
  }

  async function callRegister(
    input: SessionKeyRegisterRequest,
    expected: { sid: string; kid: string },
    operation: SessionKeyOperation,
  ): Promise<SessionKeyRegisterResponse> {
    let raw: unknown
    try {
      raw = await transport.register(input)
    } catch (error) {
      throw sessionKeyErrorFromUnknown(error, operation)
    }
    return validateRegisterResponse(raw, expected, operation)
  }

  async function callRotate(
    input: SessionKeyRotateRequest,
    expected: { activeKid: string; previousKid: string },
    operation: SessionKeyOperation,
    fallbackRetireAt: number,
  ): Promise<SessionKeyRotateResponse> {
    let raw: unknown
    try {
      raw = await transport.rotate(input)
    } catch (error) {
      throw sessionKeyErrorFromUnknown(error, operation)
    }
    return validateRotateResponse(raw, expected, operation, fallbackRetireAt)
  }

  /* ------------------------------ 基础校验 / 密码学 ------------------------------ */

  function inspectRecord(
    record: StoredSessionKey,
    sid: string,
    operation: SessionKeyOperation,
  ): { record: StoredSessionKey; dropRotation: boolean } {
    const issues = validateStoredSessionKey(record, sid)
    const activeIssues = issues.filter((issue) => !issue.startsWith('rotation:'))
    if (activeIssues.length > 0) {
      throw new SessionKeyError(
        'key-lost',
        `[session-key] local session key record is invalid (${activeIssues.join(',')})`,
        { operation, reason: `invalid-record:${activeIssues[0]}`, retryable: false },
      )
    }
    return { record, dropRotation: issues.some((issue) => issue.startsWith('rotation:')) }
  }

  async function repairRotationIfNeeded(
    sid: string,
    record: StoredSessionKey,
    operation: SessionKeyOperation,
  ): Promise<StoredSessionKey> {
    if (readPendingRotation(record) !== null) return record
    const cleaned = withoutPendingRotation(record)
    if (cleaned === record) return record
    const replaced = await replaceRecord(record.kid, cleaned, operation)
    if (replaced) return cleaned
    const latest = await loadRecord(sid, operation)
    if (latest === null) return cleaned
    const inspected = inspectRecord(latest, sid, operation)
    return inspected.dropRotation ? withoutPendingRotation(latest) : latest
  }

  function currentTime(operation: SessionKeyOperation): number {
    let value: unknown
    try {
      value = now()
    } catch (error) {
      throw new SessionKeyError('invalid-input', '[session-key] clock failed', {
        operation,
        reason: 'clock-failed',
        cause: error,
      })
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new SessionKeyError('invalid-input', '[session-key] clock returned an invalid time', {
        operation,
        reason: 'invalid-clock',
      })
    }
    return value
  }

  function resolveNonce(
    operation: SessionKeyOperation,
    override?: string,
    generator?: () => string,
  ): string {
    if (override !== undefined) {
      if (!isSignV3Nonce(override)) {
        throw invalidInput(
          operation,
          'invalid-nonce',
          '[session-key] nonce must be 32 lowercase hex chars',
        )
      }
      return override
    }
    const fn = generator ?? options.nonce
    if (fn !== undefined) {
      let value: unknown
      try {
        value = fn()
      } catch (error) {
        throw new SessionKeyError('random-unavailable', '[session-key] nonce generator failed', {
          operation,
          reason: 'nonce-failed',
          retryable: true,
          cause: error,
        })
      }
      if (typeof value !== 'string' || !isSignV3Nonce(value)) {
        throw new SessionKeyError(
          'random-unavailable',
          '[session-key] nonce generator returned invalid nonce',
          {
            operation,
            reason: 'invalid-nonce',
          },
        )
      }
      return value
    }
    let bytes: unknown
    try {
      if (options.randomBytes !== undefined) {
        bytes = options.randomBytes(16)
      } else {
        const cryptoObject = (
          globalThis as { crypto?: { getRandomValues?: (target: Uint8Array) => unknown } }
        ).crypto
        if (cryptoObject === undefined || typeof cryptoObject.getRandomValues !== 'function') {
          throw new Error('crypto.getRandomValues unavailable')
        }
        const buffer = new Uint8Array(16)
        cryptoObject.getRandomValues(buffer)
        bytes = buffer
      }
    } catch (error) {
      throw new SessionKeyError('random-unavailable', '[session-key] CSPRNG is unavailable', {
        operation,
        reason: 'rng-unavailable',
        retryable: true,
        cause: error,
      })
    }
    if (!looksLikeBytes(bytes) || bytes.length !== 16) {
      throw new SessionKeyError(
        'random-unavailable',
        '[session-key] CSPRNG returned invalid bytes',
        {
          operation,
          reason: 'invalid-random',
        },
      )
    }
    return bytesToHex(bytes)
  }

  async function generateKey(operation: SessionKeyOperation): Promise<{
    material: unknown
    spki: string
    fp: string
    kid: string
  }> {
    let raw: unknown
    try {
      raw = await cryptoPort.generate()
    } catch (error) {
      if (isSessionKeyError(error)) throw error
      throw new SessionKeyError('crypto-unavailable', '[session-key] p256 key generation failed', {
        operation,
        reason: 'keygen-failed',
        retryable: true,
        cause: error,
      })
    }
    if (!isRecord(raw)) {
      throw new SessionKeyError(
        'crypto-unavailable',
        '[session-key] key provider returned no key',
        {
          operation,
          reason: 'invalid-keypair',
        },
      )
    }
    const { material, spki, fp, kid } = raw
    if (
      material === undefined ||
      material === null ||
      typeof spki !== 'string' ||
      spki.length === 0 ||
      typeof fp !== 'string' ||
      typeof kid !== 'string'
    ) {
      throw new SessionKeyError(
        'crypto-unavailable',
        '[session-key] key provider returned invalid facts',
        {
          operation,
          reason: 'invalid-keypair',
        },
      )
    }
    let expectedKid: string
    let expectedFp: string
    try {
      expectedKid = sessionKeyKidForSpki(spki)
      expectedFp = sessionKeyFingerprint(spki)
    } catch (error) {
      throw new SessionKeyError(
        'crypto-unavailable',
        '[session-key] key provider returned invalid SPKI',
        {
          operation,
          reason: 'invalid-spki',
          cause: error,
        },
      )
    }
    if (
      kid !== expectedKid ||
      fp !== expectedFp ||
      !isSignV3Kid(kid) ||
      !SIGN_V3_SHA256_HEX_PATTERN.test(fp)
    ) {
      throw new SessionKeyError('crypto-unavailable', '[session-key] key facts do not match SPKI', {
        operation,
        reason: 'key-facts-mismatch',
      })
    }
    return { material, spki, fp, kid }
  }

  async function signMessage(
    material: unknown,
    message: string,
    operation: SessionKeyOperation,
  ): Promise<string> {
    let raw: unknown
    try {
      raw = await cryptoPort.sign(material, message)
    } catch (error) {
      if (isSessionKeyError(error)) throw error
      throw new SessionKeyError('crypto-unavailable', '[session-key] p256 signing failed', {
        operation,
        reason: 'sign-failed',
        retryable: true,
        cause: error,
      })
    }
    const signature =
      typeof raw === 'string' ? raw : looksLikeBytes(raw) ? bytesToBase64Url(raw) : null
    if (signature === null || !isSignV3Signature(signature)) {
      throw new SessionKeyError(
        'crypto-unavailable',
        '[session-key] p256 signing returned invalid signature',
        {
          operation,
          reason: 'invalid-signature',
        },
      )
    }
    return signature
  }

  function buildPopRaw(
    parts: {
      purpose: 'register' | 'rotate'
      sid: string
      userId: string
      deviceId: string
      kid: string
      fp: string
      previousKid: string
      challengeId: string
      challenge: string
      issuedAt: number
      expiresAt: number
    },
    operation: SessionKeyOperation,
  ): string {
    try {
      return buildSessionKeyPopRaw({
        purpose: parts.purpose,
        sid: parts.sid,
        userId: parts.userId,
        deviceId: parts.deviceId,
        kid: parts.kid,
        alg: SIGN_V3_ALG,
        spkiSha256Hex: parts.fp,
        previousKid: parts.previousKid,
        challengeId: parts.challengeId,
        challenge: parts.challenge,
        issuedAt: parts.issuedAt,
        expiresAt: parts.expiresAt,
      })
    } catch (error) {
      throw new SessionKeyError('invalid-input', '[session-key] failed to build PoP raw', {
        operation,
        reason: 'pop-raw-failed',
        cause: error,
      })
    }
  }

  /* ------------------------------ 登记（pending → active） ------------------------------ */

  /**
   * `register` challenge / 响应遇到 40127 时，用 status 判定是否只是“本地 pending、服务端已 active 同 kid”
   * （例如 register 已提交但响应丢失 / 本地 commit 前崩溃）。是 → 对齐成本地 active 并视为成功；
   * 否 → 返回 null，由调用方按原错误抛出（revoked → session-revoked）。
   */
  async function adoptPendingIfServerActive(
    sid: string,
    candidate: StoredSessionKey,
    generation: number,
    operation: SessionKeyOperation,
  ): Promise<SessionKeyEnsureResult | null> {
    let statusResult: SessionKeyStatus
    try {
      statusResult = await callStatus(operation)
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'session-changed') throw error
      return null
    }
    assertGeneration(sid, generation, operation)
    if (statusResult.key.state === 'revoked') {
      throw sessionRevokedError(operation, 'key_state_revoked')
    }
    if (statusResult.key.state !== 'active' || statusResult.key.activeKid !== candidate.kid) {
      return null
    }
    try {
      await reconcileInternal(sid, generation)
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'session-changed') throw error
      return null
    }
    assertGeneration(sid, generation, operation)
    const latest = await loadRecord(sid, operation)
    if (
      latest !== null &&
      latest.kid === candidate.kid &&
      (latest.state ?? 'active') === 'active'
    ) {
      return { sid, kid: candidate.kid, reused: true, registered: false }
    }
    return null
  }

  async function registerPending(
    sid: string,
    candidate: StoredSessionKey,
    generation: number,
    operation: SessionKeyOperation,
  ): Promise<SessionKeyEnsureResult> {
    const attempts = 1 + challengeRetries
    let lastError: SessionKeyError | null = null
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      assertGeneration(sid, generation, operation)
      if (revokedSids.has(sid)) throw sessionRevokedError(operation, 'key_state_revoked')
      let challenge: SessionKeyChallengeResponse
      try {
        challenge = await callChallenge({ purpose: 'register' }, sid, operation)
      } catch (error) {
        const mapped = isSessionKeyError(error)
          ? error
          : sessionKeyErrorFromUnknown(error, operation)
        if (mapped.serverCode === 40127) {
          // 服务端已 active 同 kid（真实 server 在 challenge 阶段即 40127 already_registered）：
          // 先按 status 对齐，成功则采用，避免把已登记的 pending 当丢钥 / 触发重登。
          const adopted = await adoptPendingIfServerActive(sid, candidate, generation, operation)
          if (adopted !== null) return adopted
        }
        throw mapped
      }
      assertGeneration(sid, generation, operation)
      const raw = buildPopRaw(
        {
          purpose: 'register',
          sid,
          userId: challenge.userId,
          deviceId: challenge.deviceId,
          kid: candidate.kid,
          fp: candidate.fp,
          previousKid: '',
          challengeId: challenge.challengeId,
          challenge: challenge.challenge,
          issuedAt: challenge.issuedAt,
          expiresAt: challenge.expiresAt,
        },
        operation,
      )
      const signature = await signMessage(candidate.material, raw, operation)
      assertGeneration(sid, generation, operation)
      let response: SessionKeyRegisterResponse
      try {
        response = await callRegister(
          {
            challengeId: challenge.challengeId,
            kid: candidate.kid,
            alg: SIGN_V3_ALG,
            publicKey: candidate.spki,
            signature,
          },
          { sid, kid: candidate.kid },
          operation,
        )
      } catch (error) {
        const mapped = isSessionKeyError(error)
          ? error
          : sessionKeyErrorFromUnknown(error, operation)
        if (mapped.code === 'challenge-rejected' && attempt < attempts - 1) {
          lastError = mapped
          continue
        }
        throw mapped
      }
      assertGeneration(sid, generation, operation)
      void response
      const committed: StoredSessionKey = { ...candidate, state: 'active', rotation: undefined }
      let replaced = await replaceRecord(candidate.kid, committed, operation)
      if (!replaced) {
        const latest = await loadRecord(sid, operation)
        if (
          latest !== null &&
          latest.kid === candidate.kid &&
          (latest.state ?? 'active') === 'active'
        ) {
          return { sid, kid: candidate.kid, reused: true, registered: true }
        }
        if (latest !== null && latest.kid !== candidate.kid) {
          throw new SessionKeyError(
            'key-lost',
            '[session-key] local key changed while registering',
            {
              operation,
              reason: 'register-commit-conflict',
              retryable: false,
            },
          )
        }
        replaced = await replaceRecord(candidate.kid, committed, operation)
      }
      if (!replaced) {
        throw new SessionKeyError(
          'store-unavailable',
          '[session-key] registered key could not be committed locally',
          { operation, reason: 'register-commit-failed', retryable: true },
        )
      }
      return { sid, kid: candidate.kid, reused: false, registered: true }
    }
    throw (
      lastError ??
      new SessionKeyError('challenge-rejected', '[session-key] registration challenge failed', {
        operation,
        retryable: true,
      })
    )
  }

  async function ensureTask(sid: string, generation: number): Promise<SessionKeyEnsureResult> {
    const operation: SessionKeyOperation = 'ensure'
    assertGeneration(sid, generation, operation)
    if (revokedSids.has(sid)) throw sessionRevokedError(operation, 'key_state_revoked')

    let record = await loadRecord(sid, operation)
    if (record !== null) {
      let inspected = inspectRecord(record, sid, operation)
      let current = inspected.dropRotation
        ? await repairRotationIfNeeded(sid, inspected.record, operation)
        : inspected.record
      if (current.rotation !== undefined || (current.state ?? 'active') === 'pending') {
        // 崩溃 / 上次 rotate 或 register 未提交：先按 status best-effort 对齐，再决定复用 / 重试登记。
        // pending + server active 同 kid → 标 active（V3R-04）；rotating → 提升 / 清候选；server none → 保留 pending 重试。
        let reconciled: SessionKeyReconcileResult | null = null
        try {
          reconciled = await reconcileInternal(sid, generation)
        } catch (error) {
          if (isSessionKeyError(error) && error.code === 'session-changed') throw error
          // status 不可用：继续用本地旧 active key（retiring 宽限内仍可用）。
        }
        assertGeneration(sid, generation, operation)
        if (reconciled !== null) {
          if (reconciled.server.state === 'revoked') {
            throw sessionRevokedError(operation, 'key_state_revoked')
          }
          if (reconciled.server.state === 'active' && reconciled.keyLost) {
            throw new SessionKeyError(
              'key-lost',
              '[session-key] server has a different active key for this session',
              { operation, reason: 'server-active-key-mismatch', retryable: false },
            )
          }
        }
        record = await loadRecord(sid, operation)
        if (record !== null) {
          inspected = inspectRecord(record, sid, operation)
          current = inspected.dropRotation
            ? await repairRotationIfNeeded(sid, inspected.record, operation)
            : inspected.record
        }
      }
      if (record !== null) {
        if ((current.state ?? 'active') === 'active') {
          return { sid, kid: current.kid, reused: true, registered: false }
        }
        return registerPending(sid, current, generation, operation)
      }
    }

    // Absent：生成候选 → 原子落盘（并发失败方采用 winner）→ challenge/PoP/register。
    const key = await generateKey(operation)
    assertGeneration(sid, generation, operation)
    const createdAt = currentTime(operation)
    const candidate: StoredSessionKey = {
      v: 1,
      sid,
      kid: key.kid,
      alg: SIGN_V3_ALG,
      spki: key.spki,
      fp: key.fp,
      createdAt,
      expiresAt: createdAt + recordTtlMs,
      material: key.material,
      state: 'pending',
    }
    const saved = await saveIfAbsentRecord(candidate, operation)
    assertGeneration(sid, generation, operation)
    let adopted = saved.record
    const inspected = inspectRecord(adopted, sid, operation)
    adopted = inspected.dropRotation
      ? await repairRotationIfNeeded(sid, inspected.record, operation)
      : inspected.record
    if ((adopted.state ?? 'active') === 'active') {
      // 并发 winner 已完成登记
      return { sid, kid: adopted.kid, reused: true, registered: false }
    }
    return registerPending(sid, adopted, generation, operation)
  }

  function ensureRegistered(sid: string): Promise<SessionKeyEnsureResult> {
    assertSid(sid, 'ensure')
    const generation = generationOf(sid)
    return singleFlight(`ensure:${sid}:${generation}`, () =>
      observed(
        'ensure',
        () =>
          withOptionalLock(sid, 'ensure', () =>
            withSidLock(sid, () => ensureTask(sid, generation)),
          ),
        (result) => ({ kid: result.kid, reused: result.reused }),
      ),
    )
  }

  /* ------------------------------ 轮换 ------------------------------ */

  async function rotateTask(sid: string, generation: number): Promise<SessionKeyRotateResult> {
    const operation: SessionKeyOperation = 'rotate'
    assertGeneration(sid, generation, operation)
    if (revokedSids.has(sid)) throw sessionRevokedError(operation, 'key_state_revoked')

    let record = await loadRecord(sid, operation)
    if (record === null) {
      throw new SessionKeyError('no-key', '[session-key] cannot rotate without a local key', {
        operation,
        reason: 'no-active-key',
        retryable: false,
      })
    }
    let inspected = inspectRecord(record, sid, operation)
    record = inspected.dropRotation
      ? await repairRotationIfNeeded(sid, inspected.record, operation)
      : inspected.record

    if (record.rotation !== undefined) {
      try {
        await reconcileInternal(sid, generation)
      } catch (error) {
        if (isSessionKeyError(error) && error.code === 'session-changed') throw error
      }
      assertGeneration(sid, generation, operation)
      const reloaded = await loadRecord(sid, operation)
      if (reloaded === null) {
        throw new SessionKeyError('no-key', '[session-key] cannot rotate without a local key', {
          operation,
          reason: 'no-active-key',
          retryable: false,
        })
      }
      inspected = inspectRecord(reloaded, sid, operation)
      record = inspected.dropRotation
        ? await repairRotationIfNeeded(sid, inspected.record, operation)
        : inspected.record
      if (record.rotation !== undefined) {
        throw new SessionKeyError(
          'rotate-rejected',
          '[session-key] a rotation is already in progress',
          {
            operation,
            reason: 'rotation-in-progress',
            retryable: true,
          },
        )
      }
    }
    if ((record.state ?? 'active') !== 'active') {
      throw new SessionKeyError('rotate-rejected', '[session-key] local key is not active', {
        operation,
        reason: 'no-active-key',
        retryable: false,
      })
    }

    const previousRecord = record
    const previousKid = record.kid
    const previousMaterial = record.material
    const newKey = await generateKey(operation)
    assertGeneration(sid, generation, operation)
    const createdAt = currentTime(operation)
    const candidate: PendingSessionKeyRotation = {
      kid: newKey.kid,
      alg: SIGN_V3_ALG,
      spki: newKey.spki,
      fp: newKey.fp,
      createdAt,
      expiresAt: createdAt + recordTtlMs,
      material: newKey.material,
      previousKid,
      startedAt: createdAt,
    }
    const staged: StoredSessionKey = { ...record, state: 'active', rotation: candidate }
    const stagedOk = await replaceRecord(previousKid, staged, operation)
    if (!stagedOk) {
      throw new SessionKeyError(
        'rotate-rejected',
        '[session-key] local key changed before rotation',
        {
          operation,
          reason: 'concurrent-change',
          retryable: true,
        },
      )
    }
    const rollback = async (): Promise<void> => {
      try {
        await store.replace(previousKid, previousRecord)
      } catch {
        // 保留在途候选：下一次 ensure / reconcile 按 status 恢复；旧 key 在宽限内仍可用。
      }
    }

    const attempts = 1 + challengeRetries
    let lastError: SessionKeyError | null = null
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      assertGeneration(sid, generation, operation)
      let challenge: SessionKeyChallengeResponse
      try {
        challenge = await callChallenge({ purpose: 'rotate', previousKid }, sid, operation)
      } catch (error) {
        const mapped = isSessionKeyError(error)
          ? error
          : sessionKeyErrorFromUnknown(error, operation)
        if (mapped.code === 'challenge-rejected' && attempt < attempts - 1) {
          lastError = mapped
          continue
        }
        await rollback()
        throw mapped
      }
      assertGeneration(sid, generation, operation)
      const raw = buildPopRaw(
        {
          purpose: 'rotate',
          sid,
          userId: challenge.userId,
          deviceId: challenge.deviceId,
          kid: newKey.kid,
          fp: newKey.fp,
          previousKid,
          challengeId: challenge.challengeId,
          challenge: challenge.challenge,
          issuedAt: challenge.issuedAt,
          expiresAt: challenge.expiresAt,
        },
        operation,
      )
      let signature: string
      let previousSignature: string
      try {
        signature = await signMessage(newKey.material, raw, operation)
        previousSignature = await signMessage(previousMaterial, raw, operation)
      } catch (error) {
        await rollback()
        throw error
      }
      assertGeneration(sid, generation, operation)
      let response: SessionKeyRotateResponse
      try {
        response = await callRotate(
          {
            challengeId: challenge.challengeId,
            kid: newKey.kid,
            alg: SIGN_V3_ALG,
            publicKey: newKey.spki,
            signature,
            previousKid,
            previousSignature,
          },
          { activeKid: newKey.kid, previousKid },
          operation,
          currentTime(operation) + SIGN_V3_ROTATE_GRACE_MS,
        )
      } catch (error) {
        const mapped = isSessionKeyError(error)
          ? error
          : sessionKeyErrorFromUnknown(error, operation)
        if (mapped.code === 'challenge-rejected' && attempt < attempts - 1) {
          lastError = mapped
          continue
        }
        if (isAmbiguousSessionKeyFailure(mapped)) {
          // 服务端可能已提交 rotate（网络断开 / timeout / 5xx）；**不能 rollback** 丢掉新私钥。
          // 保留在途候选并抛可恢复的歧义错误：ensure / signRequest / reconcile 会按 status 提升或清理。
          throw new SessionKeyError(
            'rotate-ambiguous',
            '[session-key] rotation outcome is unknown; candidate kept for reconcile',
            {
              operation,
              reason: 'rotate-outcome-unknown',
              retryable: true,
              ...(mapped.serverCode === undefined ? {} : { serverCode: mapped.serverCode }),
              cause: mapped,
            },
          )
        }
        await rollback()
        throw mapped
      }
      assertGeneration(sid, generation, operation)

      const committed: StoredSessionKey = {
        v: 1,
        sid,
        kid: newKey.kid,
        alg: SIGN_V3_ALG,
        spki: newKey.spki,
        fp: newKey.fp,
        createdAt,
        expiresAt: createdAt + recordTtlMs,
        material: newKey.material,
        state: 'active',
      }
      let replaced = await replaceRecord(previousKid, committed, operation)
      if (!replaced) {
        const latest = await loadRecord(sid, operation)
        if (
          latest !== null &&
          latest.kid === previousKid &&
          latest.rotation !== undefined &&
          latest.rotation.kid === newKey.kid
        ) {
          replaced = await replaceRecord(previousKid, committed, operation)
        }
      }
      if (!replaced) {
        // 服务端已接受：保留在途候选，不丢新私钥；下一次 ensure / reconcile 会提升它。
        throw new SessionKeyError(
          'store-unavailable',
          '[session-key] rotated key could not be committed locally; reconcile will promote it',
          { operation, reason: 'rotate-commit-failed', retryable: true },
        )
      }
      return { sid, kid: newKey.kid, previousKid, previousRetireAt: response.previousRetireAt }
    }
    await rollback()
    throw (
      lastError ??
      new SessionKeyError('challenge-rejected', '[session-key] rotation challenge failed', {
        operation,
        retryable: true,
      })
    )
  }

  function rotate(sid: string): Promise<SessionKeyRotateResult> {
    assertSid(sid, 'rotate')
    const generation = generationOf(sid)
    return singleFlight(`rotate:${sid}:${generation}`, () =>
      observed(
        'rotate',
        () =>
          withOptionalLock(sid, 'rotate', () =>
            withSidLock(sid, () => rotateTask(sid, generation)),
          ),
        (result) => ({ kid: result.kid, previousKid: result.previousKid }),
      ),
    )
  }

  /* ------------------------------ 撤销 / 清理 ------------------------------ */

  async function revokeTask(sid: string, generation: number): Promise<SessionKeyRevokeResult> {
    const operation: SessionKeyOperation = 'revoke'
    assertGeneration(sid, generation, operation)
    let alreadyRevoked = false
    let response: unknown
    try {
      response = await transport.revoke()
    } catch (error) {
      const mapped = sessionKeyErrorFromUnknown(error, operation)
      if (mapped.serverCode === 40127) alreadyRevoked = true
      else throw mapped
    }
    if (!alreadyRevoked && response !== true) {
      throw new SessionKeyError(
        'revoke-rejected',
        '[session-key] server did not confirm revocation',
        {
          operation,
          reason: 'server-returned-false',
          retryable: false,
        },
      )
    }
    // 服务端已撤销 / 已 revoked：本地清 + 内存 tombstone（阻止同实例再 ensure / sign）。
    revokedSids.add(sid)
    bumpGeneration(sid)
    await deleteRecord(sid, operation)
    return { sid, revoked: true, alreadyRevoked, localCleared: true }
  }

  function revoke(sid: string): Promise<SessionKeyRevokeResult> {
    assertSid(sid, 'revoke')
    const generation = generationOf(sid)
    return singleFlight(`revoke:${sid}:${generation}`, () =>
      observed(
        'revoke',
        () =>
          withOptionalLock(sid, 'revoke', () =>
            withSidLock(sid, () => revokeTask(sid, generation)),
          ),
        () => ({}),
      ),
    )
  }

  async function clearTask(sid: string): Promise<void> {
    const operation: SessionKeyOperation = 'clear'
    bumpGeneration(sid)
    revokedSids.delete(sid)
    await deleteRecord(sid, operation)
  }

  function clear(sid: string): Promise<void> {
    assertSid(sid, 'clear')
    return observed('clear', () => clearTask(sid))
  }

  async function clearAllExceptTask(keepSid: string | null): Promise<void> {
    const operation: SessionKeyOperation = 'clear'
    if (keepSid !== null) assertSid(keepSid, 'clear')
    let sids: string[]
    try {
      sids = await store.listSids()
    } catch (error) {
      throw storeError(error, operation)
    }
    for (const other of sids) {
      if (other === keepSid) continue
      bumpGeneration(other)
      revokedSids.delete(other)
      await deleteRecord(other, operation)
    }
    for (const tombstone of [...revokedSids]) {
      if (tombstone !== keepSid) revokedSids.delete(tombstone)
    }
  }

  function clearAllExcept(keepSid: string | null): Promise<void> {
    return observed('clear', () => clearAllExceptTask(keepSid))
  }

  function clearAll(): Promise<void> {
    return clearAllExcept(null)
  }

  /* ------------------------------ 状态 / 对齐 ------------------------------ */

  function status(sid: string): Promise<SessionKeyStatus> {
    assertSid(sid, 'status')
    return observed('status', () => callStatus('status'))
  }

  async function reconcileInternal(
    sid: string,
    generation: number,
  ): Promise<SessionKeyReconcileResult> {
    const operation: SessionKeyOperation = 'reconcile'
    let record = await loadRecord(sid, operation)
    let dropRotation = false
    if (record !== null) {
      const inspected = inspectRecord(record, sid, operation)
      dropRotation = inspected.dropRotation
      if (dropRotation) record = withoutPendingRotation(record)
    }
    const statusResult = await callStatus(operation)
    assertGeneration(sid, generation, operation)
    const server = statusResult.key
    const localKid = record?.kid ?? null
    const serverActive = server.state === 'active' ? server.activeKid : null
    let activeKid: string | null = serverActive
    let changed = false
    let keyLost = false
    let needsRelogin = false
    let local: SessionKeyReconcileResult['local'] =
      record === null ? 'none' : (record.state ?? 'active')

    if (record === null) {
      keyLost = server.state === 'active'
      needsRelogin =
        server.state === 'active' ||
        server.state === 'revoked' ||
        !statusResult.registration.allowed
      return {
        sid,
        local: 'none',
        server,
        localKid,
        activeKid,
        changed: false,
        keyLost,
        needsRelogin,
      }
    }

    const state = record.state ?? 'active'
    if (state === 'pending') {
      if (server.state === 'active' && server.activeKid === record.kid) {
        const replaced = await replaceRecord(record.kid, { ...record, state: 'active' }, operation)
        if (replaced) {
          changed = true
          local = 'active'
        }
        activeKid = record.kid
      } else if (server.state === 'active') {
        await deleteRecord(sid, operation)
        changed = true
        local = 'none'
        keyLost = true
        needsRelogin = true
        activeKid = serverActive
      } else if (server.state === 'revoked') {
        await deleteRecord(sid, operation)
        changed = true
        local = 'none'
        keyLost = true
        needsRelogin = true
        activeKid = null
      } else {
        if (dropRotation) {
          const replaced = await replaceRecord(
            record.kid,
            withoutPendingRotation(record),
            operation,
          )
          if (replaced) changed = true
        }
        needsRelogin = !statusResult.registration.allowed
      }
    } else if (server.state === 'revoked') {
      await deleteRecord(sid, operation)
      changed = true
      local = 'none'
      keyLost = true
      needsRelogin = true
      activeKid = null
    } else if (server.state === 'none') {
      await deleteRecord(sid, operation)
      changed = true
      local = 'none'
      keyLost = true
      needsRelogin = !statusResult.registration.allowed
      activeKid = null
    } else if (serverActive === record.kid) {
      if (dropRotation || record.rotation !== undefined) {
        const replaced = await replaceRecord(record.kid, withoutPendingRotation(record), operation)
        if (replaced) changed = true
      }
      local = 'active'
      activeKid = record.kid
    } else if (
      record.rotation !== undefined &&
      readPendingRotation(record) !== null &&
      serverActive === record.rotation.kid
    ) {
      const promoted = promotePendingRotation(record)
      const replaced = await replaceRecord(record.kid, promoted, operation)
      if (replaced) {
        changed = true
        local = 'active'
        activeKid = promoted.kid
      } else {
        keyLost = true
        needsRelogin = true
      }
    } else {
      // 服务端 active 是本地不持有的 key；本地旧 key 可能仍在 retiring 宽限内。
      keyLost = true
      needsRelogin = true
      activeKid = serverActive
      if (dropRotation) {
        const replaced = await replaceRecord(record.kid, withoutPendingRotation(record), operation)
        if (replaced) changed = true
      }
    }

    return { sid, local, server, localKid, activeKid, changed, keyLost, needsRelogin }
  }

  function reconcile(sid: string): Promise<SessionKeyReconcileResult> {
    assertSid(sid, 'reconcile')
    return observed(
      'reconcile',
      () =>
        withOptionalLock(sid, 'reconcile', () =>
          withSidLock(sid, () => reconcileInternal(sid, generationOf(sid))),
        ),
      (result) => ({
        ...(result.activeKid === null ? {} : { kid: result.activeKid }),
        ...(result.keyLost ? { reason: 'key-lost' } : {}),
      }),
    )
  }

  /* ------------------------------ 读取 ------------------------------ */

  async function getActive(sid: string): Promise<SessionKeyPublicRecord | null> {
    assertSid(sid, 'load')
    if (revokedSids.has(sid)) return null
    const record = await loadRecord(sid, 'load')
    if (record === null) return null
    const inspected = inspectRecord(record, sid, 'load')
    const current = inspected.dropRotation ? withoutPendingRotation(record) : record
    if ((current.state ?? 'active') !== 'active') return null
    return toSessionKeyPublicRecord(current)
  }

  async function getActiveKid(sid: string): Promise<string | null> {
    const active = await getActive(sid)
    return active?.kid ?? null
  }

  /* ------------------------------ v3 请求签名 ------------------------------ */

  function mergeSignHeaders(
    input: SessionKeySignInput,
  ): Record<string, string | string[] | undefined> {
    const headers: Record<string, string | string[] | undefined> = { ...(input.headers ?? {}) }
    const override = (name: string, value: string): void => {
      const lower = name.toLowerCase()
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) delete headers[key]
      }
      headers[name] = value
    }
    if (input.contentType !== undefined) override('Content-Type', input.contentType)
    if (input.ticketId !== undefined) override('X-Sign-Ticket', input.ticketId)
    return headers
  }

  async function signRequestInternal(
    sid: string,
    input: SessionKeySignInput,
    defaults?: { ua?: string; now?: () => number; nonce?: () => string },
  ): Promise<SessionKeySignedHeaders> {
    const operation: SessionKeyOperation = 'sign'
    assertSid(sid, operation)
    if (!isRecord(input)) throw invalidInput(operation, 'invalid-sign-input')
    if (typeof input.method !== 'string' || input.method.length === 0) {
      throw invalidInput(operation, 'invalid-method', '[session-key] method is required')
    }
    if (typeof input.path !== 'string') {
      throw invalidInput(operation, 'invalid-path', '[session-key] path must be a string')
    }
    const ua = input.ua ?? defaults?.ua
    if (typeof ua !== 'string' || ua.length === 0) {
      throw invalidInput(operation, 'missing-ua', '[session-key] ua is required for v3 signing')
    }
    if (revokedSids.has(sid)) throw sessionRevokedError(operation, 'key_state_revoked')

    const timestamp = input.now ?? (defaults?.now ?? now)()
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp < 0) {
      throw new SessionKeyError('invalid-input', '[session-key] invalid timestamp for signing', {
        operation,
        reason: 'invalid-timestamp',
      })
    }
    const nonce = resolveNonce(operation, input.nonce, defaults?.nonce)

    const record = await loadRecord(sid, operation)
    if (record === null) {
      throw new SessionKeyError('no-key', '[session-key] no local key for this session', {
        operation,
        reason: 'no-local-record',
        retryable: true,
      })
    }
    let inspected = inspectRecord(record, sid, operation)
    let current = inspected.dropRotation
      ? await repairRotationIfNeeded(sid, inspected.record, operation)
      : inspected.record
    if ((current.state ?? 'active') !== 'active') {
      throw new SessionKeyError('no-key', '[session-key] local key is not registered yet', {
        operation,
        reason: 'registration-pending',
        retryable: true,
      })
    }

    if (current.rotation !== undefined) {
      // 崩溃后的一次性对齐：status 可用时提升 / 清理在途候选；不可用则继续用旧 active key。
      try {
        const generation = generationOf(sid)
        await withSidLock(sid, () => reconcileInternal(sid, generation))
      } catch (error) {
        if (isSessionKeyError(error) && error.code === 'session-changed') throw error
      }
      const reloaded = await loadRecord(sid, operation)
      if (reloaded === null) {
        throw new SessionKeyError('no-key', '[session-key] no local key for this session', {
          operation,
          reason: 'no-local-record',
          retryable: true,
        })
      }
      inspected = inspectRecord(reloaded, sid, operation)
      current = inspected.dropRotation
        ? await repairRotationIfNeeded(sid, inspected.record, operation)
        : inspected.record
      if ((current.state ?? 'active') !== 'active') {
        throw new SessionKeyError('no-key', '[session-key] local key is not registered yet', {
          operation,
          reason: 'registration-pending',
          retryable: true,
        })
      }
    }

    const wireBodyOption: string | null | undefined =
      input.wireBody !== undefined ? input.wireBody : input.body === undefined ? null : undefined
    const request: SignableRequestV3 = {
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(wireBodyOption === undefined ? { body: input.body } : { wireBody: wireBodyOption }),
      headers: mergeSignHeaders(input),
    }

    let prepared: ReturnType<typeof prepareSignV3Request>
    try {
      prepared = prepareSignV3Request(request, { timestamp, nonce, kid: current.kid, sid }, ua)
    } catch (error) {
      throw new SessionKeyError('invalid-input', '[session-key] invalid sign request', {
        operation,
        reason: 'prepare-failed',
        cause: error,
      })
    }

    const signature = await signMessage(current.material, prepared.raw, operation)
    const signed = buildSignV3RequestHeaders(prepared, signature)
    const headers: SessionKeySignedHeaders = {
      'X-Sign-Version': signed['X-Sign-Version'],
      'X-Sign': signed['X-Sign'],
      'X-Timestamp': signed['X-Timestamp'],
      'X-Nonce': signed['X-Nonce'],
    }
    if (prepared.ticketId !== '') headers['X-Sign-Ticket'] = prepared.ticketId
    return headers
  }

  function describeSignedHeaders(
    headers: SessionKeySignedHeaders,
  ): Partial<SessionKeyTelemetryEvent> {
    const parsed = parseSignV3Envelope(headers['X-Sign'])
    return parsed === null ? {} : { kid: parsed.kid }
  }

  function runSign(
    sid: string,
    input: SessionKeySignInput,
    defaults?: { ua?: string; now?: () => number; nonce?: () => string },
  ): Promise<SessionKeySignedHeaders> {
    return observed('sign', () => signRequestInternal(sid, input, defaults), describeSignedHeaders)
  }

  function signRequest(sid: string, input: SessionKeySignInput): Promise<SessionKeySignedHeaders> {
    assertSid(sid, 'sign')
    return runSign(sid, input)
  }

  function createSigner(signerOptions: SessionKeySignerOptions): SessionKeySigner {
    if (!isRecord(signerOptions) || typeof signerOptions.getSid !== 'function') {
      throw invalidInput('sign', 'invalid-signer-options', '[session-key] getSid is required')
    }
    if (typeof signerOptions.ua !== 'string' || signerOptions.ua.length === 0) {
      throw invalidInput('sign', 'missing-ua', '[session-key] signer ua is required')
    }
    if (signerOptions.now !== undefined && typeof signerOptions.now !== 'function') {
      throw invalidInput('sign', 'invalid-signer-options')
    }
    if (signerOptions.nonce !== undefined && typeof signerOptions.nonce !== 'function') {
      throw invalidInput('sign', 'invalid-signer-options')
    }
    const defaults = {
      ua: signerOptions.ua,
      ...(signerOptions.now === undefined ? {} : { now: signerOptions.now }),
      ...(signerOptions.nonce === undefined ? {} : { nonce: signerOptions.nonce }),
    }
    return {
      sign(input: SessionKeySignInput): Promise<SessionKeySignedHeaders> {
        let sid: string | null | undefined
        try {
          sid = signerOptions.getSid()
        } catch (error) {
          return Promise.reject(
            new SessionKeyError('invalid-input', '[session-key] getSid failed', {
              operation: 'sign',
              reason: 'get-sid-failed',
              cause: error,
            }),
          )
        }
        if (sid === null || sid === undefined || sid === '') {
          return Promise.reject(
            new SessionKeyError('no-key', '[session-key] no current session for signing', {
              operation: 'sign',
              reason: 'no-session',
              retryable: true,
            }),
          )
        }
        if (typeof sid !== 'string' || !isSignV3Sid(sid)) {
          return Promise.reject(
            invalidInput(
              'sign',
              'invalid-sid',
              '[session-key] current sid is not 32 lowercase hex chars',
            ),
          )
        }
        return runSign(sid, input, defaults)
      },
    }
  }

  return {
    ensureRegistered,
    rotate,
    revoke,
    status,
    reconcile,
    signRequest,
    createSigner,
    getActive,
    getActiveKid,
    clear,
    clearAllExcept,
    clearAll,
  }
}

export { toSessionKeyLogView }
