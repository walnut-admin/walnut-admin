import type { CryptoProviderInput } from '@walnut/crypto-sdk'
import { aesGcmDecrypt, base64ToBytes, bytesToUtf8, isCryptoError } from '@walnut/crypto-sdk'
import { StorageError } from '@walnut/storage-sdk'

/**
 * Read-only decoder for the legacy Web ciphertext produced before the vault:
 *   base64( iv(12) | ct | tag(16) )  — AES-256-GCM, no AAD, no kid / version.
 *
 * This is the exact format produced by the legacy `enhancedAesGcmLocalStorage`
 * (`platform-web/client/src/browser/crypto/symmetric/aes-gcm.ts`). It exists
 * only to migrate old Web installs; v1 values are never written again.
 * Web migration belongs to the platform adapter, not the platform-any SDK.
 */
export const LEGACY_IV_BYTES = 12
export const LEGACY_TAG_BYTES = 16
export const LEGACY_MIN_PAYLOAD_BYTES = LEGACY_IV_BYTES + LEGACY_TAG_BYTES

export interface DecryptLegacyValueOptions {
  crypto?: CryptoProviderInput
}

/**
 * Decrypt a legacy v1 value with the old extractable master key. Throws
 * `StorageError` (`corrupt` for malformed / wrong-key / tampered values,
 * `missing-key` when no key was supplied) — never returns null.
 */
export async function decryptLegacyValue(
  key: CryptoKey,
  encoded: string,
  options: DecryptLegacyValueOptions = {},
): Promise<string> {
  if (typeof encoded !== 'string' || typeof key !== 'object' || key === null) {
    throw new StorageError('corrupt', { operation: 'migration', reason: 'legacy-invalid-input' })
  }

  let payload: Uint8Array
  try {
    payload = base64ToBytes(encoded)
  } catch {
    throw new StorageError('corrupt', { operation: 'migration', reason: 'legacy-not-base64' })
  }
  if (payload.length < LEGACY_MIN_PAYLOAD_BYTES) {
    throw new StorageError('corrupt', { operation: 'migration', reason: 'legacy-too-short' })
  }

  const iv = payload.slice(0, LEGACY_IV_BYTES)
  const tag = payload.slice(payload.length - LEGACY_TAG_BYTES)
  const ct = payload.slice(LEGACY_IV_BYTES, payload.length - LEGACY_TAG_BYTES)

  try {
    const plaintext = await aesGcmDecrypt({ key, iv, ct, tag, crypto: options.crypto })
    return bytesToUtf8(plaintext)
  } catch (error) {
    if (isCryptoError(error) && error.code === 'key-unavailable') {
      throw new StorageError('missing-key', {
        operation: 'migration',
        reason: 'legacy-key-unavailable',
      })
    }
    throw new StorageError('corrupt', {
      operation: 'migration',
      reason: 'legacy-authentication-failed',
    })
  }
}
