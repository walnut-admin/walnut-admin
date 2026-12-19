import type { CryptoProviderInput } from '@walnut/crypto-sdk'
import type {
  KeyringPort,
  ReencryptSummary,
  RotateResult,
  VaultSetOptions,
  VaultStoragePort,
} from '@walnut/storage-sdk'
import { generateAes256Key } from '@walnut/crypto-sdk'
import {
  assertNamespace,
  assertRecordKey,
  isEncodedRecord,
  isStorageError,
  Keyring,
  parseRecord,
  SecureVault,
  StorageError,
} from '@walnut/storage-sdk'
import { decryptLegacyValue } from './legacy'

/**
 * Web platform adapter for local encrypted storage (platform-web layer, not
 * storage-sdk core): localStorage-shaped records + injected IDB keyring port +
 * optional cross-tab lock (`navigator.locks`). Platform-any core owns record
 * v2/AAD/keyring/SecureVault; this adapter owns Web migration (legacy
 * `aes-gcm-master` → non-extractable keyring → allowlisted v1 → v2 → verify →
 * delete legacy key; failure keeps the old key for dual read, retries idempotently).
 * // LINK: packages/platform-web/client/README.md
 */

export interface WebVaultKeyringPort extends KeyringPort {
  /** Old extractable `aes-gcm-master` CryptoKey (or null when absent). */
  loadLegacyKey: () => Promise<CryptoKey | null>
  deleteLegacyKey: () => Promise<void>
}

export type WebLockRunner = <T>(name: string, run: () => Promise<T>) => Promise<T>

export interface WebStorageVaultOptions {
  namespace: string
  storage: VaultStoragePort
  keyringPort: WebVaultKeyringPort
  /**
   * Storage keys that the legacy enhanced adapter encrypted. Migration only
   * inspects this allowlist and only retires the legacy key when all of them
   * are verified. Omit / empty to keep the legacy key read-only (dual read
   * without migration).
   */
  legacyKeys?: readonly string[]
  lock?: WebLockRunner
  lockName?: string
  now?: () => number
  crypto?: CryptoProviderInput
  generateKey?: () => Promise<CryptoKey>
  maxPlaintextBytes?: number
  /** Observability hook; receives secret-free typed errors only. */
  onMigrationError?: (error: StorageError) => void
}

export type MigrationStatus = 'no-legacy' | 'legacy-readonly' | 'complete' | 'failed'

export interface MigrationResult {
  status: MigrationStatus
  migrated: string[]
  alreadyMigrated: string[]
  failed: string[]
  legacyKeyRetired: boolean
  errors: StorageError[]
}

export interface WebRotateResult extends RotateResult {
  reencrypt: ReencryptSummary
  /** Kids retired after a fully successful re-encrypt (empty unless `retireOldKeys` was requested). */
  retired: string[]
}

const EMPTY_REENCRYPT: ReencryptSummary = {
  reencrypted: 0,
  alreadyCurrent: 0,
  expiredRemoved: 0,
  skipped: 0,
}

function toMigrationError(error: unknown, recordKey?: string): StorageError {
  if (isStorageError(error)) return error
  return new StorageError('corrupt', {
    operation: 'migration',
    reason: 'unexpected-error',
    ...(recordKey === undefined ? {} : { recordKey }),
  })
}

export class WebStorageVault {
  readonly namespace: string
  private readonly storage: VaultStoragePort
  private readonly keyringPort: WebVaultKeyringPort
  private readonly legacyKeys: readonly string[]
  private readonly legacyKeySet: ReadonlySet<string>
  private readonly lock: WebLockRunner | undefined
  private readonly lockName: string
  private readonly nowFn: () => number
  private readonly crypto: CryptoProviderInput | undefined
  private readonly generateKey: (() => Promise<CryptoKey>) | undefined
  private readonly maxPlaintextBytes: number | undefined
  private readonly onMigrationError: ((error: StorageError) => void) | undefined

  private keyringValue: Keyring | null = null
  private vaultValue: SecureVault | null = null
  private legacyKey: CryptoKey | null = null
  private migrationState: MigrationResult = {
    status: 'no-legacy',
    migrated: [],
    alreadyMigrated: [],
    failed: [],
    legacyKeyRetired: false,
    errors: [],
  }
  private initPromise: Promise<void> | null = null
  private queueTail: Promise<void> = Promise.resolve()
  private closed = false

  constructor(options: WebStorageVaultOptions) {
    this.namespace = assertNamespace(options.namespace, 'migration')
    this.storage = options.storage
    this.keyringPort = options.keyringPort
    this.legacyKeys = [...new Set(options.legacyKeys ?? [])].filter((key) => key.length > 0)
    this.legacyKeySet = new Set(this.legacyKeys)
    this.lock = options.lock
    this.lockName = options.lockName ?? `walnut-storage-vault:${this.namespace}`
    this.nowFn = options.now ?? (() => Date.now())
    this.crypto = options.crypto
    this.generateKey = options.generateKey
    this.maxPlaintextBytes = options.maxPlaintextBytes
    this.onMigrationError = options.onMigrationError
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StorageError('unavailable', { reason: 'vault-closed' })
    }
  }

  private runExclusive<T>(run: () => Promise<T>): Promise<T> {
    if (this.lock) return this.lock(this.lockName, run)
    const result = this.queueTail.then(run, run)
    this.queueTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  get keyring(): Keyring {
    if (this.keyringValue === null) {
      throw new StorageError('unavailable', { reason: 'not-initialized' })
    }
    return this.keyringValue
  }

  get vault(): SecureVault {
    if (this.vaultValue === null) {
      throw new StorageError('unavailable', { reason: 'not-initialized' })
    }
    return this.vaultValue
  }

  /** Single-flight initialization + first migration attempt (never twice in a realm). */
  init(): Promise<void> {
    if (this.closed)
      return Promise.reject(new StorageError('unavailable', { reason: 'vault-closed' }))
    this.initPromise ??= this.runExclusive(() => this.initializeLocked()).catch(
      (error: unknown) => {
        this.initPromise = null
        throw error
      },
    )
    return this.initPromise
  }

  private async initializeLocked(): Promise<void> {
    const keyring = await Keyring.open({
      port: this.keyringPort,
      generateKey: this.generateKey,
      now: this.nowFn,
      crypto: this.crypto,
    })
    this.keyringValue = keyring
    this.vaultValue = new SecureVault({
      keyring,
      storage: this.storage,
      namespace: this.namespace,
      now: this.nowFn,
      crypto: this.crypto,
      maxPlaintextBytes: this.maxPlaintextBytes,
    })
    await this.migrateLocked()
  }

  /**
   * Attempt legacy migration. Never throws for data-level failures: records
   * the result + errors, keeps the legacy key for dual read, and lets the app
   * continue. Retry via `migrateLegacy()` or the next init.
   */
  private async migrateLocked(): Promise<MigrationResult> {
    const errors: StorageError[] = []
    const migrated: string[] = []
    const alreadyMigrated: string[] = []
    const failed: string[] = []

    let legacyKey: CryptoKey | null
    try {
      legacyKey = await this.keyringPort.loadLegacyKey()
    } catch {
      const error = new StorageError('unavailable', {
        operation: 'migration',
        reason: 'load-legacy-key-failed',
      })
      this.legacyKey = null
      this.migrationState = {
        status: 'failed',
        migrated,
        alreadyMigrated,
        failed,
        legacyKeyRetired: false,
        errors: [error],
      }
      this.reportMigrationError(error)
      return this.migrationState
    }

    if (legacyKey === null) {
      this.legacyKey = null
      this.migrationState = {
        status: 'no-legacy',
        migrated,
        alreadyMigrated,
        failed,
        legacyKeyRetired: false,
        errors,
      }
      return this.migrationState
    }

    // Dual read is available while the old key exists; never used for writes.
    this.legacyKey = legacyKey

    if (this.legacyKeys.length === 0) {
      this.migrationState = {
        status: 'legacy-readonly',
        migrated,
        alreadyMigrated,
        failed,
        legacyKeyRetired: false,
        errors,
      }
      return this.migrationState
    }

    const vault = this.vault
    for (const recordKey of this.legacyKeys) {
      let raw: string | null
      try {
        raw = this.storage.getItem(recordKey)
      } catch {
        failed.push(recordKey)
        errors.push(
          new StorageError('unavailable', {
            operation: 'migration',
            reason: 'storage-read-failed',
            recordKey,
          }),
        )
        continue
      }
      if (raw === null) continue

      if (isEncodedRecord(raw)) {
        try {
          const record = parseRecord(raw)
          if (record.ns !== this.namespace) {
            throw new StorageError('corrupt', {
              operation: 'migration',
              reason: 'namespace-mismatch',
              recordKey,
              kid: record.kid,
            })
          }
          // Verify decryptability (expired records are removed & treated as ok).
          await vault.get(recordKey)
          alreadyMigrated.push(recordKey)
        } catch (error) {
          failed.push(recordKey)
          errors.push(toMigrationError(error, recordKey))
        }
        continue
      }

      try {
        const plaintext = await decryptLegacyValue(legacyKey, raw, { crypto: this.crypto })
        // v2 write (new non-extractable key, AAD, readback-verified).
        await vault.set(recordKey, plaintext)
        const verified = await vault.get(recordKey)
        if (verified !== plaintext) {
          throw new StorageError('corrupt', {
            operation: 'migration',
            reason: 'migration-verify-failed',
            recordKey,
          })
        }
        migrated.push(recordKey)
      } catch (error) {
        failed.push(recordKey)
        errors.push(toMigrationError(error, recordKey))
      }
    }

    let legacyKeyRetired = false
    if (failed.length === 0) {
      try {
        await this.keyringPort.deleteLegacyKey()
        this.legacyKey = null
        legacyKeyRetired = true
      } catch {
        errors.push(
          new StorageError('write-failed', {
            operation: 'migration',
            reason: 'legacy-key-delete-failed',
          }),
        )
      }
    }

    const status: MigrationStatus = legacyKeyRetired ? 'complete' : 'failed'
    this.migrationState = {
      status,
      migrated,
      alreadyMigrated,
      failed,
      legacyKeyRetired,
      errors,
    }
    if (errors.length > 0) {
      for (const error of errors) this.reportMigrationError(error)
    }
    return this.migrationState
  }

  private reportMigrationError(error: StorageError): void {
    if (!this.onMigrationError) return
    try {
      this.onMigrationError(error)
    } catch {
      // Observability callbacks must never affect storage correctness.
    }
  }

  private readRaw(key: string): string | null {
    try {
      return this.storage.getItem(key)
    } catch {
      throw new StorageError('unavailable', { operation: 'vault-get', recordKey: key })
    }
  }

  /** Current migration state snapshot (use `init()` first). */
  getMigrationState(): MigrationResult {
    return {
      ...this.migrationState,
      migrated: [...this.migrationState.migrated],
      alreadyMigrated: [...this.migrationState.alreadyMigrated],
      failed: [...this.migrationState.failed],
      errors: [...this.migrationState.errors],
    }
  }

  /**
   * Read: v2 record → decrypt with keyring key (AAD checked). Legacy v1 value
   * → decrypt with the legacy key only while it is still present (dual read).
   * Missing → null. Corrupt / wrong key / missing legacy key → typed error.
   */
  async get(key: string): Promise<string | null> {
    this.assertOpen()
    assertRecordKey(key, 'vault-get')
    await this.init()
    const raw = this.readRaw(key)
    if (raw === null) return null
    if (isEncodedRecord(raw)) return this.vault.get(key)

    if (this.legacyKey !== null) {
      try {
        return await decryptLegacyValue(this.legacyKey, raw, { crypto: this.crypto })
      } catch (error) {
        throw isStorageError(error)
          ? error
          : new StorageError('corrupt', {
              operation: 'vault-get',
              reason: 'legacy-decrypt-failed',
              recordKey: key,
            })
      }
    }
    if (this.legacyKeySet.has(key)) {
      throw new StorageError('missing-key', {
        operation: 'vault-get',
        reason: 'legacy-key-unavailable',
        recordKey: key,
      })
    }
    throw new StorageError('corrupt', {
      operation: 'vault-get',
      reason: 'unexpected-format',
      recordKey: key,
    })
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

  /** Always writes a v2 record with the current non-extractable kid. */
  async set(key: string, value: string, options: VaultSetOptions = {}): Promise<void> {
    this.assertOpen()
    assertRecordKey(key, 'vault-set')
    await this.init()
    await this.runExclusive(() => this.vault.set(key, value, options))
  }

  async setJson(key: string, value: unknown, options: VaultSetOptions = {}): Promise<void> {
    this.assertOpen()
    await this.init()
    await this.runExclusive(() => this.vault.setJson(key, value, options))
  }

  async remove(key: string): Promise<void> {
    this.assertOpen()
    assertRecordKey(key, 'vault-remove')
    await this.init()
    await this.runExclusive(() => this.vault.remove(key))
  }

  /** Namespace-scoped: removes only v2 records that belong to this namespace. */
  async clear(): Promise<number> {
    this.assertOpen()
    await this.init()
    return this.runExclusive(() => this.vault.clear())
  }

  async keys(): Promise<string[]> {
    this.assertOpen()
    await this.init()
    return this.vault.keys()
  }

  /** Re-encrypt all v2 records in this namespace with the current key. */
  async reencryptAll(): Promise<ReencryptSummary> {
    this.assertOpen()
    await this.init()
    return this.runExclusive(() => this.vault.reencryptAll())
  }

  /**
   * Rotate + re-encrypt all records (concurrent rotations converge on one
   * generation; the loser does not re-encrypt). `retireOldKeys: true` retires
   * old generations only after every record re-encrypt succeeded.
   */
  async rotate(options: { retireOldKeys?: boolean } = {}): Promise<WebRotateResult> {
    this.assertOpen()
    await this.init()
    return this.runExclusive(async () => {
      const result = await this.keyring.rotate()
      if (!result.rotated) {
        return { ...result, reencrypt: { ...EMPTY_REENCRYPT }, retired: [] }
      }
      const reencrypt = await this.vault.reencryptAll()
      const retired = options.retireOldKeys === true ? await this.retireOldKeysLocked() : []
      return { ...result, reencrypt, retired }
    })
  }

  /**
   * Retire every non-current generation from the keyring. Callers must ensure
   * all records that still reference old kids were re-encrypted (rotate with
   * `retireOldKeys: true` does this automatically).
   */
  async retireOldKeys(): Promise<string[]> {
    this.assertOpen()
    await this.init()
    return this.runExclusive(() => this.retireOldKeysLocked())
  }

  private async retireOldKeysLocked(): Promise<string[]> {
    const retired: string[] = []
    const oldKids = this.keyring
      .list()
      .filter((entry) => !entry.isCurrent)
      .map((entry) => entry.kid)
    for (const kid of oldKids) {
      if (kid === this.keyring.currentKid) continue
      await this.keyring.retire(kid)
      retired.push(kid)
    }
    return retired
  }

  /**
   * Retry legacy migration. Idempotent; returns the latest state. When the
   * legacy key is already gone this reports `no-legacy` (see
   * `getMigrationState()` for the historical result).
   */
  async migrateLegacy(): Promise<MigrationResult> {
    this.assertOpen()
    await this.init()
    return this.runExclusive(() => this.migrateLocked())
  }

  /** Drop in-memory key references (keyring handles + legacy key). */
  close(): void {
    this.closed = true
    this.legacyKey = null
    this.keyringValue?.clearMemory()
  }
}

/** Open + initialize a Web storage vault (runs keyring init + first migration). */
export async function openWebStorageVault(
  options: WebStorageVaultOptions,
): Promise<WebStorageVault> {
  const vault = new WebStorageVault(options)
  await vault.init()
  return vault
}

/** Default non-extractable key factory for Web installs (shared crypto-sdk default untouched). */
export function createNonExtractableVaultKey(): Promise<CryptoKey> {
  return generateAes256Key({ extractable: false })
}
