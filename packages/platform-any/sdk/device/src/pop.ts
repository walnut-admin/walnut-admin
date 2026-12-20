import type { DeviceIdentityErrorNormalizer, DeviceIdentityOperation } from './errors'
/**
 * `@walnut/device-identity-sdk/pop`：PoP 与 R2-B 旧钥 proof 的纯协议（无状态 / 无 HTTP / 无存储）。
 * challenge → 设备私钥解 nonce →（previousChallenge 时旧私钥解 previousNonce；旧钥不在手 →
 * old-key-proof-required）→ initial → 校验回值：true 接受；与提交公钥一致的 PEM 接受；另一把
 * 已登记 PEM → old-key-proof-required（registered-key-mismatch）；其它 → initial-rejected。
 * force 由调用方显式给出（同钥 force 幂等，不同钥 force 触发 R2-B 双 proof），不隐藏。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */
import type {
  DeviceChallengeRequest,
  DeviceHandshakeTransport,
  DeviceInitialRequest,
  DeviceKeyCryptoPort,
  DevicePopExtensions,
  DeviceSignChallenge,
} from './ports'
import {
  DeviceIdentityError,
  deviceIdentityError,
  isDeviceIdentityError,
  toDeviceIdentityError,
} from './errors'
import { isPlainRecord, looksLikeSpkiPem, normalizePublicKeyPem } from './util'

export interface ParseSignChallengeOptions {
  operation?: DeviceIdentityOperation
}

/**
 * 解析并校验 challenge 响应核心字段：`challengeId` / `challenge` 必须是非空字符串；
 * `previousChallenge` 允许缺失 / null / ''（DTO serializer 可能给 null），非空字符串保留。
 * `issuedAt` / `expiresAt` 若为有限数则透传（pre-auth 扩展可用），否则忽略。
 */
export function parseSignChallenge(
  value: unknown,
  options: ParseSignChallengeOptions = {},
): DeviceSignChallenge {
  const operation = options.operation ?? 'register-key'
  if (!isPlainRecord(value)) {
    throw deviceIdentityError('malformed-response', operation, {
      reason: 'challenge-not-object',
    })
  }
  const challengeId = value.challengeId
  if (typeof challengeId !== 'string' || challengeId.length === 0 || challengeId.length > 128) {
    throw deviceIdentityError('malformed-response', operation, {
      reason: 'invalid-challenge-id',
    })
  }
  const challenge = value.challenge
  if (typeof challenge !== 'string' || challenge.length === 0 || challenge.length > 8192) {
    throw deviceIdentityError('malformed-response', operation, {
      reason: 'invalid-challenge',
    })
  }
  let previousChallenge: string | undefined
  const rawPrevious = value.previousChallenge
  if (rawPrevious !== undefined && rawPrevious !== null) {
    if (typeof rawPrevious !== 'string' || rawPrevious.length > 8192) {
      throw deviceIdentityError('malformed-response', operation, {
        reason: 'invalid-previous-challenge',
      })
    }
    if (rawPrevious !== '') previousChallenge = rawPrevious
  }
  const issuedAt = value.issuedAt
  const expiresAt = value.expiresAt
  return {
    challengeId,
    challenge,
    ...(previousChallenge === undefined ? {} : { previousChallenge }),
    ...(typeof issuedAt === 'number' && Number.isFinite(issuedAt) ? { issuedAt } : {}),
    ...(typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? { expiresAt } : {}),
  }
}

/**
 * 用设备私钥解 challenge（base64 RSA-OAEP-SHA256 密文 → UTF-8 nonce）。
 * 失败 / 空 nonce → `challenge-decrypt-failed`（静态 message；底层错误只作 cause，不进 message）。
 */
export async function decryptSignChallengeNonce<K>(
  crypto: DeviceKeyCryptoPort<K>,
  privateKey: K,
  challengeBase64: string,
  operation: DeviceIdentityOperation = 'decrypt-challenge',
): Promise<string> {
  let nonce: unknown
  try {
    nonce = await crypto.decryptChallenge(privateKey, challengeBase64)
  } catch (error) {
    throw new DeviceIdentityError('challenge-decrypt-failed', undefined, {
      operation,
      reason: 'challenge-decrypt-failed',
      cause: error,
    })
  }
  if (typeof nonce !== 'string' || nonce === '') {
    throw deviceIdentityError('challenge-decrypt-failed', operation, { reason: 'empty-nonce' })
  }
  if (nonce.length > 1024) {
    throw deviceIdentityError('challenge-decrypt-failed', operation, { reason: 'invalid-nonce' })
  }
  return nonce
}

const CORE_INITIAL_FIELDS = ['rsaPubKey', 'force', 'challengeId', 'nonce', 'previousNonce'] as const

/** 扩展字段不能覆盖核心 PoP 字段（防止 host hook 意外伪造 PoP / force）。 */
function sanitizeExtra(extra: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!isPlainRecord(extra)) return {}
  const copy: Record<string, unknown> = { ...extra }
  for (const key of CORE_INITIAL_FIELDS) delete copy[key]
  return copy
}

export interface BuildSignInitialRequestInput {
  publicKeyPem: string
  force: boolean
  challenge: Pick<DeviceSignChallenge, 'challengeId'>
  nonce: string
  previousNonce?: string
  /** 扩展字段（如 admin pre-auth `preAuthKey`）；核心字段永远由本函数写入，不可被覆盖。 */
  extra?: Record<string, unknown>
}

/**
 * 纯构造 `/security/sign/initial` 请求体（含 R2-B `previousNonce` 仅在存在时带）。
 * 扩展字段放在 `extra` 下，由 transport adapter 合并进 HTTP body（核心字段优先，不可被覆盖）；
 * 与 `DeviceChallengeRequest.extra` 同形。
 */
export function buildSignInitialRequest(input: BuildSignInitialRequestInput): DeviceInitialRequest {
  const safeExtra = sanitizeExtra(input.extra)
  return {
    rsaPubKey: input.publicKeyPem,
    force: input.force,
    challengeId: input.challenge.challengeId,
    nonce: input.nonce,
    ...(input.previousNonce === undefined ? {} : { previousNonce: input.previousNonce }),
    ...(Object.keys(safeExtra).length === 0 ? {} : { extra: safeExtra }),
  }
}

/** `initial` 回值校验结果：`accepted`（true，写入 / 同钥 force 幂等）或 `already-registered`（回吐当前 PEM）。 */
export type SignInitialResponseStatus = 'accepted' | 'already-registered'

/**
 * 统一校验 `initial` 回值：`true` → accepted；与提交公钥一致的 SPKI PEM → already-registered；
 * 另一把已登记公钥 PEM → `old-key-proof-required`（registered-key-mismatch）；其它 → `initial-rejected`。
 */
export function validateSignInitialResponse(
  value: unknown,
  publicKeyPem: string,
  operation: DeviceIdentityOperation = 'register-key',
): SignInitialResponseStatus {
  if (value === true) return 'accepted'
  if (typeof value === 'string') {
    const returned = value.trim()
    if (looksLikeSpkiPem(returned)) {
      if (returned === normalizePublicKeyPem(publicKeyPem)) return 'already-registered'
      throw deviceIdentityError('old-key-proof-required', operation, {
        reason: 'registered-key-mismatch',
      })
    }
    throw deviceIdentityError('initial-rejected', operation, {
      reason: 'unexpected-initial-response',
    })
  }
  throw deviceIdentityError('initial-rejected', operation, {
    reason: value === false ? 'initial-rejected' : 'unexpected-initial-response',
  })
}

export interface DeviceSignInitialPopInput<K> {
  crypto: DeviceKeyCryptoPort<K>
  transport: DeviceHandshakeTransport
  publicKeyPem: string
  privateKey: K
  force: boolean
  /**
   * 计划内换钥 / 过期续期时传入旧私钥；缺失而 challenge 要求旧 proof → `old-key-proof-required`。
   */
  previousPrivateKey?: K | null
  extensions?: DevicePopExtensions
  operation?: DeviceIdentityOperation
  normalizeError?: DeviceIdentityErrorNormalizer
}

export interface DeviceSignInitialPopResult {
  challenge: DeviceSignChallenge
  nonce: string
  previousNonce?: string
  initial: SignInitialResponseStatus
  usedPreviousProof: boolean
}

async function readExtension(
  label: string,
  read: () => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>,
  operation: DeviceIdentityOperation,
): Promise<Record<string, unknown> | undefined> {
  let value: Record<string, unknown> | undefined
  try {
    value = await read()
  } catch (error) {
    if (isDeviceIdentityError(error)) throw error
    throw new DeviceIdentityError('extension-failed', undefined, {
      operation,
      reason: `${label}-failed`,
      cause: error,
    })
  }
  if (value === undefined) return undefined
  if (!isPlainRecord(value)) {
    throw deviceIdentityError('extension-failed', operation, { reason: `invalid-${label}` })
  }
  return value
}

/**
 * 执行一轮 PoP：challenge → 解 nonce（+ 旧 proof）→ initial → 校验回值。
 * 只做协议；不写存储、不改材料缓存、不自动 reset（reset 编排在 root）。传输错误经
 * `toDeviceIdentityError` 归一：adapter 抛 `DeviceIdentityError` 或用 `normalizeError` 映射。
 */
export async function runSignInitialPop<K>(
  input: DeviceSignInitialPopInput<K>,
): Promise<DeviceSignInitialPopResult> {
  const operation = input.operation ?? 'register-key'
  const normalize = input.normalizeError
  const extensions = input.extensions

  const challengeExtra =
    extensions?.challengeExtra === undefined
      ? undefined
      : await readExtension('challenge-extra', () => extensions.challengeExtra!(), operation)

  let rawChallenge: unknown
  try {
    const request: DeviceChallengeRequest = {
      rsaPubKey: input.publicKeyPem,
      force: input.force,
      ...(challengeExtra === undefined ? {} : { extra: challengeExtra }),
    }
    rawChallenge = await input.transport.challenge(request)
  } catch (error) {
    throw toDeviceIdentityError(error, operation, 'transport-failed', normalize)
  }
  const challenge = parseSignChallenge(rawChallenge, { operation })

  const nonce = await decryptSignChallengeNonce(
    input.crypto,
    input.privateKey,
    challenge.challenge,
    operation,
  )

  let previousNonce: string | undefined
  if (challenge.previousChallenge !== undefined) {
    const previousPrivateKey = input.previousPrivateKey
    if (previousPrivateKey === undefined || previousPrivateKey === null) {
      throw deviceIdentityError('old-key-proof-required', operation, {
        reason: 'old-key-unavailable',
      })
    }
    try {
      previousNonce = await decryptSignChallengeNonce(
        input.crypto,
        previousPrivateKey,
        challenge.previousChallenge,
        operation,
      )
    } catch (error) {
      throw new DeviceIdentityError('previous-challenge-decrypt-failed', undefined, {
        operation,
        reason: 'previous-challenge-decrypt-failed',
        cause: error,
      })
    }
  }

  const initialExtra =
    extensions?.initialExtra === undefined
      ? undefined
      : await readExtension(
          'initial-extra',
          () =>
            extensions.initialExtra!({
              publicKeyPem: input.publicKeyPem,
              force: input.force,
              challenge,
              nonce,
              ...(previousNonce === undefined ? {} : { previousNonce }),
            }),
          operation,
        )

  const initialRequest = buildSignInitialRequest({
    publicKeyPem: input.publicKeyPem,
    force: input.force,
    challenge,
    nonce,
    ...(previousNonce === undefined ? {} : { previousNonce }),
    ...(initialExtra === undefined ? {} : { extra: initialExtra }),
  })

  let rawInitial: unknown
  try {
    rawInitial = await input.transport.initial(initialRequest)
  } catch (error) {
    throw toDeviceIdentityError(error, operation, 'transport-failed', normalize)
  }
  const initial = validateSignInitialResponse(rawInitial, input.publicKeyPem, operation)

  return {
    challenge,
    nonce,
    ...(previousNonce === undefined ? {} : { previousNonce }),
    initial,
    usedPreviousProof: previousNonce !== undefined,
  }
}
