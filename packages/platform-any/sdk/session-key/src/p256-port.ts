/**
 * `@walnut/crypto-sdk` 的 P256Provider → `SessionKeyCryptoPort` 适配（推荐接线）。
 *
 * Web/Desktop 用 `@walnut/crypto-sdk/p256`（WebCrypto，私钥默认 non-extractable）；miniapp / mobile
 * pure-JS 用 `/p256-purejs`（noble，注入 CSPRNG）；两者同形，SDK 不关心后端差异、不降级。
 * 安全：WebCrypto 生成结果若 `extractable !== false` → 失败；kid/fp 必须匹配 SPKI；
 * 签名必须是 86 字符 base64url；不读取 / 导出私钥材料。
 */

import type { SessionKeyCryptoPort, SessionKeyP256Provider } from './types'
import {
  isSignV3Kid,
  isSignV3Signature,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'
import { isSessionKeyError, SessionKeyError } from './errors'

const SIGN_V3_ALG = 'ES256' as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/**
 * 把 P-256 provider 包成会话密钥 crypto 端口。
 * 生成固定 `extractablePrivate: false`；WebCrypto 后端若仍返回可导出私钥 → fail-closed。
 */
export function createP256CryptoPort(provider: SessionKeyP256Provider): SessionKeyCryptoPort {
  const candidate = asRecord(provider)
  if (
    candidate === null ||
    typeof candidate.generateKeyPair !== 'function' ||
    typeof candidate.sign !== 'function'
  ) {
    throw new SessionKeyError(
      'invalid-input',
      '[session-key] p256 provider is missing generateKeyPair/sign',
      {
        operation: 'generate',
        reason: 'invalid-p256-provider',
      },
    )
  }

  return {
    async generate() {
      let pair: unknown
      try {
        pair = await provider.generateKeyPair({ extractablePrivate: false })
      } catch (error) {
        if (isSessionKeyError(error)) throw error
        throw new SessionKeyError('crypto-unavailable', '[session-key] p256 keygen failed', {
          operation: 'generate',
          reason: 'keygen-failed',
          retryable: true,
          cause: error,
        })
      }

      const record = asRecord(pair)
      if (record === null) {
        throw new SessionKeyError(
          'crypto-unavailable',
          '[session-key] p256 keygen returned invalid pair',
          {
            operation: 'generate',
            reason: 'invalid-keypair',
          },
        )
      }
      // Fail closed: the WebCrypto backend must never hand back an extractable private key.
      const privateKey = asRecord(record.privateKey)
      const extractable =
        privateKey !== null && typeof privateKey.extractable === 'boolean'
          ? privateKey.extractable
          : undefined
      if (provider.kind === 'webcrypto' && extractable !== false) {
        throw new SessionKeyError(
          'crypto-unavailable',
          '[session-key] webcrypto provider returned an exportable private key',
          { operation: 'generate', reason: 'exportable-key' },
        )
      }

      const spki = record.spki
      const fp = record.fp
      const kid = record.kid
      if (
        typeof spki !== 'string' ||
        spki.length === 0 ||
        typeof fp !== 'string' ||
        typeof kid !== 'string'
      ) {
        throw new SessionKeyError(
          'crypto-unavailable',
          '[session-key] p256 keygen returned invalid public facts',
          {
            operation: 'generate',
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
          '[session-key] p256 keygen returned invalid SPKI',
          {
            operation: 'generate',
            reason: 'invalid-spki',
            cause: error,
          },
        )
      }
      if (kid !== expectedKid || fp !== expectedFp || !isSignV3Kid(kid)) {
        throw new SessionKeyError(
          'crypto-unavailable',
          '[session-key] p256 key facts do not match SPKI',
          {
            operation: 'generate',
            reason: 'key-facts-mismatch',
          },
        )
      }
      if (record.privateKey === undefined || record.privateKey === null) {
        throw new SessionKeyError(
          'crypto-unavailable',
          '[session-key] p256 keygen returned no private handle',
          {
            operation: 'generate',
            reason: 'missing-private-handle',
          },
        )
      }
      return { material: record.privateKey, spki, fp, kid }
    },

    async sign(material, message) {
      let signature: unknown
      try {
        signature = await provider.sign({
          privateKey: material,
          message,
        })
      } catch (error) {
        if (isSessionKeyError(error)) throw error
        throw new SessionKeyError('crypto-unavailable', '[session-key] p256 sign failed', {
          operation: 'sign',
          reason: 'sign-failed',
          retryable: true,
          cause: error,
        })
      }
      if (typeof signature !== 'string' || !isSignV3Signature(signature)) {
        throw new SessionKeyError(
          'crypto-unavailable',
          '[session-key] p256 sign returned invalid signature',
          {
            operation: 'sign',
            reason: 'invalid-signature',
          },
        )
      }
      return signature
    },
  }
}

export { SIGN_V3_ALG }
