import type { CryptoProviderInput } from '@walnut/crypto-sdk'
import type { Keyring } from './keyring'
import { StorageError } from './errors'
import {
  assertNamespace,
  assertRecordKey,
  isEncodedRecord,
  normalizeExpiration,
  openRecord,
  parseRecord,
  sealRecord,
} from './record'

/**
 * Encrypted KV / SecureVault over an injected sync string KV port. Platform adapters
 * (Web localStorage, wx storage, native secure store, test double) implement
 * `VaultStoragePort`; the core makes no DOM / platform assumptions.
 * Records are v2 with AAD; `set` encrypts with the current kid, writes, reads back and
 * decrypt-verifies, rolling back the previous raw value and throwing `write-failed` on any
 * failure. Writes are serialized in-process; missing → null; corrupt / wrong key / unknown
 * kid / version / unsupported alg → typed errors (never null). Expired → absent.
 * // LINK: README.md §4
 */

export interface VaultStoragePort {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
  key: (index: number) => string | null
  readonly length: number
}

export interface SecureVaultOptions {
  keyring: Keyring
  storage: VaultStoragePort
  namespace: string
  now?: () => number
  crypto?: CryptoProviderInput
  maxPlaintextBytes?: number
}

export interface VaultSetOptions {
  /** Absolute expiry (epoch ms). Default: no expiry. */
  exp?: number | null
}

export interface ReencryptSummary {
  /** Records re-sealed with the current kid. */
  reencrypted: number
  /** Records already sealed with the current kid. */
  alreadyCurrent: number
  /** Expired records removed while scanning. */
  expiredRemoved: number
  /** Non-v2 / other-namespace storage entries left untouched. */
  skipped: number
}

export class SecureVault {
  readonly namespace: string
  readonly keyring: Keyring
  private readonly storage: VaultStoragePort
  private readonly crypto: CryptoProviderInput | undefined
  private readonly nowFn: () => number
  private readonly maxPlaintextBytes: number | undefined
  private queueTail: Promise<void> = Promise.resolve()

  constructor(options: SecureVaultOptions) {
    this.namespace = assertNamespace(options.namespace)
    this.keyring = options.keyring
    this.storage = options.storage
    this.crypto = options.crypto
    this.nowFn = options.now ?? (() => Date.now())
    this.maxPlaintextBytes = options.maxPlaintextBytes
    if (typeof this.storage?.getItem !== 'function') {
      throw new StorageError('invalid-input', { reason: 'invalid-storage-port' })
    }
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queueTail.then(run, run)
    this.queueTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private readRaw(key: string, operation: StorageError['operation']): string | null {
    try {
      return this.storage.getItem(key)
    } catch {
      throw new StorageError('unavailable', { operation, recordKey: key })
    }
  }

  private storageKeys(): string[] {
    let length: number
    try {
      length = this.storage.length
    } catch {
      throw new StorageError('unavailable', { operation: 'vault-clear' })
    }
    const keys: string[] = []
    for (let index = 0; index < length; index += 1) {
      let key: string | null
      try {
        key = this.storage.key(index)
      } catch {
        throw new StorageError('unavailable', { operation: 'vault-clear' })
      }
      if (typeof key === 'string') keys.push(key)
    }
    return keys
  }

  private async decryptRecord(
    key: string,
    encoded: string,
  ): Promise<{ plaintext: string; kid: string }> {
    const record = parseRecord(encoded)
    if (record.ns !== this.namespace) {
      throw new StorageError('corrupt', {
        operation: 'vault-get',
        reason: 'namespace-mismatch',
        recordKey: key,
        kid: record.kid,
      })
    }
    if (record.exp !== null && this.nowFn() > record.exp) {
      try {
        this.storage.removeItem(key)
      } catch {
        // Expiry cleanup is best effort; the value is still treated as absent.
      }
      throw new ExpiredRecordError()
    }
    const cryptoKey = await this.keyring.resolveKey(record.kid)
    if (cryptoKey === undefined) {
      throw new StorageError('missing-key', {
        operation: 'vault-get',
        reason: 'kid-not-in-keyring',
        recordKey: key,
        kid: record.kid,
      })
    }
    const plaintext = await openRecord({
      encoded,
      namespace: this.namespace,
      recordKey: key,
      key: cryptoKey,
      crypto: this.crypto,
    })
    return { plaintext, kid: record.kid }
  }

  /** Read a value. Missing or expired → null; anything invalid throws. */
  async get(key: string): Promise<string | null> {
    assertRecordKey(key, 'vault-get')
    const raw = this.readRaw(key, 'vault-get')
    if (raw === null) return null
    try {
      return (await this.decryptRecord(key, raw)).plaintext
    } catch (error) {
      if (error instanceof ExpiredRecordError) return null
      throw error
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== null
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.get(key)
    if (raw === null) return null
    try {
      return JSON.parse(raw) as T
    } catch {
      throw new StorageError('corrupt', {
        operation: 'vault-get',
        reason: 'invalid-json',
        recordKey: key,
      })
    }
  }

  private async writeVerified(
    key: string,
    encoded: string,
    plaintext: string,
    previous: string | null,
  ): Promise<void> {
    try {
      this.storage.setItem(key, encoded)
    } catch {
      throw new StorageError('write-failed', {
        operation: 'vault-set',
        reason: 'set-item-failed',
        recordKey: key,
      })
    }

    let verified = false
    try {
      const readback = this.storage.getItem(key)
      if (readback === encoded) {
        const opened = await this.decryptRecord(key, readback)
        verified = opened.plaintext === plaintext
      }
    } catch {
      verified = false
    }

    if (!verified) {
      // Best-effort rollback: restore the previous raw value exactly (v1 or
      // v2), or remove the key if there was none. Never leave a half value.
      try {
        if (previous !== null) this.storage.setItem(key, previous)
        else this.storage.removeItem(key)
      } catch {
        // The original write-failed error below is the authoritative signal.
      }
      throw new StorageError('write-failed', {
        operation: 'vault-set',
        reason: 'readback-verification-failed',
        recordKey: key,
      })
    }
  }

  private async sealWithCurrent(
    key: string,
    value: string,
    exp: number | null,
  ): Promise<{ encoded: string; kid: string }> {
    const kid = this.keyring.currentKid
    const encoded = await sealRecord({
      key: this.keyring.currentKey(),
      kid,
      namespace: this.namespace,
      recordKey: key,
      plaintext: value,
      exp,
      crypto: this.crypto,
      maxPlaintextBytes: this.maxPlaintextBytes,
    })
    return { encoded, kid }
  }

  /**
   * Encrypt with the current key, write, read back and decrypt-verify. A
   * failed write / verification never leaves a new value in place: the old
   * raw value is restored and `write-failed` is thrown.
   */
  async set(key: string, value: string, options: VaultSetOptions = {}): Promise<void> {
    assertRecordKey(key, 'vault-set')
    if (typeof value !== 'string') {
      throw new StorageError('invalid-input', { operation: 'vault-set', reason: 'invalid-value' })
    }
    const exp = normalizeExpiration(options.exp)

    return this.exclusive(async () => {
      // Pick up a rotation performed by another tab before choosing the kid.
      await this.keyring.refresh()
      const previous = this.readRaw(key, 'vault-set')
      const { encoded } = await this.sealWithCurrent(key, value, exp)
      await this.writeVerified(key, encoded, value, previous)
    })
  }

  async setJson(key: string, value: unknown, options: VaultSetOptions = {}): Promise<void> {
    let serialized: string | undefined
    try {
      serialized = JSON.stringify(value)
    } catch {
      throw new StorageError('invalid-input', {
        operation: 'vault-set',
        reason: 'unserializable-json',
      })
    }
    if (typeof serialized !== 'string') {
      throw new StorageError('invalid-input', {
        operation: 'vault-set',
        reason: 'unserializable-json',
      })
    }
    await this.set(key, serialized, options)
  }

  async remove(key: string): Promise<void> {
    assertRecordKey(key, 'vault-remove')
    return this.exclusive(async () => {
      try {
        this.storage.removeItem(key)
      } catch {
        throw new StorageError('write-failed', {
          operation: 'vault-remove',
          reason: 'remove-item-failed',
          recordKey: key,
        })
      }
    })
  }

  /** Remove every v2 record belonging to this namespace (other entries untouched). */
  async clear(): Promise<number> {
    return this.exclusive(async () => {
      let removed = 0
      for (const key of this.storageKeys()) {
        const raw = this.readRaw(key, 'vault-clear')
        if (raw === null || !isEncodedRecord(raw)) continue
        let record
        try {
          record = parseRecord(raw)
        } catch {
          continue
        }
        if (record.ns !== this.namespace) continue
        try {
          this.storage.removeItem(key)
          removed += 1
        } catch {
          throw new StorageError('write-failed', {
            operation: 'vault-clear',
            reason: 'remove-item-failed',
            recordKey: key,
          })
        }
      }
      return removed
    })
  }

  /** Sorted logical keys with a valid v2 record in this namespace. */
  async keys(): Promise<string[]> {
    const found: string[] = []
    for (const key of this.storageKeys()) {
      const raw = this.readRaw(key, 'vault-get')
      if (raw === null || !isEncodedRecord(raw)) continue
      try {
        const record = parseRecord(raw)
        if (record.ns !== this.namespace) continue
        if (record.exp !== null && this.nowFn() > record.exp) continue
        found.push(key)
      } catch {
        // Corrupt values are reported by get(); listing only reports valid keys.
      }
    }
    return found.sort()
  }

  /**
   * Re-encrypt every current-namespace record with the current kid (progressive
   * rotation): old kids resolve from the keyring (dual read), each write is
   * readback-verified with rollback, expired records are removed, already-current
   * ones are skipped. Safe to re-run after a crash / partial rotation.
   */
  async reencryptAll(): Promise<ReencryptSummary> {
    return this.exclusive(async () => {
      const summary: ReencryptSummary = {
        reencrypted: 0,
        alreadyCurrent: 0,
        expiredRemoved: 0,
        skipped: 0,
      }
      await this.keyring.refresh()
      const currentKid = this.keyring.currentKid
      for (const key of this.storageKeys()) {
        const raw = this.readRaw(key, 'vault-reencrypt')
        if (raw === null || !isEncodedRecord(raw)) {
          summary.skipped += 1
          continue
        }
        const record = parseRecord(raw)
        if (record.ns !== this.namespace) {
          summary.skipped += 1
          continue
        }
        if (record.exp !== null && this.nowFn() > record.exp) {
          try {
            this.storage.removeItem(key)
            summary.expiredRemoved += 1
          } catch {
            throw new StorageError('write-failed', {
              operation: 'vault-reencrypt',
              reason: 'expired-remove-failed',
              recordKey: key,
            })
          }
          continue
        }
        if (record.kid === currentKid) {
          summary.alreadyCurrent += 1
          continue
        }

        const oldKey = await this.keyring.resolveKey(record.kid)
        if (oldKey === undefined) {
          throw new StorageError('missing-key', {
            operation: 'vault-reencrypt',
            reason: 'kid-not-in-keyring',
            recordKey: key,
            kid: record.kid,
          })
        }
        const plaintext = await openRecord({
          encoded: raw,
          namespace: this.namespace,
          recordKey: key,
          key: oldKey,
          crypto: this.crypto,
        })
        const { encoded } = await this.sealWithCurrent(key, plaintext, record.exp)
        await this.writeVerified(key, encoded, plaintext, raw)
        summary.reencrypted += 1
      }
      return summary
    })
  }
}

/** Internal control-flow marker: an expired record behaves like a missing key. */
class ExpiredRecordError extends Error {}
