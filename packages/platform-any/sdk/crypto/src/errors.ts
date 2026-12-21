/**
 * Typed, secret-free errors for the stateless crypto SDK.
 *
 * The error carries only a stable `code` and an optional coarse `stage`.
 * It never embeds keys, plaintext, ciphertext, envelopes, or the underlying
 * WebCrypto exception (whose message may echo attacker-controlled bytes).
 */

export type CryptoErrorCode =
  | 'invalid-input'
  | 'decrypt-failed'
  | 'key-unavailable'
  | 'payload-too-large'
  | 'unsupported'

/** Coarse phase that failed. v1 wire helpers use `parse` / `rsa` / `aes`; P-256 uses `p256`. */
export type CryptoErrorStage = 'parse' | 'rsa' | 'aes' | 'key' | 'p256'

export interface CryptoErrorOptions {
  stage?: CryptoErrorStage
}

export class CryptoError extends Error {
  readonly code: CryptoErrorCode
  readonly stage: CryptoErrorStage | undefined

  constructor(code: CryptoErrorCode, options: CryptoErrorOptions = {}) {
    super(options.stage === undefined ? `crypto: ${code}` : `crypto: ${code} (${options.stage})`)
    this.name = 'CryptoError'
    this.code = code
    this.stage = options.stage
  }
}

export function isCryptoError(error: unknown): error is CryptoError {
  return error instanceof CryptoError
}
