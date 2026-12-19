/**
 * Typed, secret-free errors for the local storage SDK.
 *
 * Like `@walnut/crypto-sdk`, an error carries only a stable `code` and coarse
 * metadata (`operation`, short `reason`, optional record key / kid). It never
 * embeds plaintext, ciphertext, key bytes, PEMs or the underlying exception
 * (whose message can echo attacker-controlled bytes).
 */

export type StorageErrorCode =
  | 'corrupt'
  | 'missing-key'
  | 'unsupported'
  | 'version'
  | 'invalid-input'
  | 'payload-too-large'
  | 'write-failed'
  | 'keyring-conflict'
  | 'unavailable'

export type StorageErrorOperation =
  | 'record-parse'
  | 'record-seal'
  | 'record-open'
  | 'keyring-load'
  | 'keyring-rotate'
  | 'keyring-retire'
  | 'vault-get'
  | 'vault-set'
  | 'vault-remove'
  | 'vault-clear'
  | 'vault-reencrypt'
  | 'migration'

export interface StorageErrorOptions {
  operation?: StorageErrorOperation
  /** Short machine-readable detail (never a value / secret). */
  reason?: string
  /** Logical storage key (metadata, not a secret). */
  recordKey?: string
  /** Key id (metadata, not key material). */
  kid?: string
}

export class StorageError extends Error {
  readonly code: StorageErrorCode
  readonly operation: StorageErrorOperation | undefined
  readonly reason: string | undefined
  readonly recordKey: string | undefined
  readonly kid: string | undefined

  constructor(code: StorageErrorCode, options: StorageErrorOptions = {}) {
    super(
      options.operation === undefined
        ? `storage: ${code}`
        : `storage: ${code} (${options.operation})`,
    )
    this.name = 'StorageError'
    this.code = code
    this.operation = options.operation
    this.reason = options.reason
    this.recordKey = options.recordKey
    this.kid = options.kid
  }
}

export function isStorageError(error: unknown): error is StorageError {
  return error instanceof StorageError
}
