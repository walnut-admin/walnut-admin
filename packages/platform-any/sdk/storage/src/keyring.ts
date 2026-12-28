import type { CryptoProviderInput } from '@walnut/crypto-sdk'
import { generateAes256Key, isCryptoError, randomBytes } from '@walnut/crypto-sdk'
import { isStorageError, StorageError } from './errors'
import { assertKid } from './record'

/**
 * Keyring — generation / `kid` bookkeeping for the local vault root key.
 * Keys: crypto-sdk AES-256-GCM `CryptoKey` (`extractable:false`) by default for
 * Web; raw-key adapters (miniapp: wx files, no WebCrypto) may inject 32-byte
 * `Uint8Array` keys via `generateKey` + raw-aware port — Web defaults stay
 * non-extractable `CryptoKey`. `rotate()` keeps old keys for dual read;
 * `retire(kid)` drops a non-current key; `clearMemory()` drops handles.
 * Multi-tab: atomic `createIfAbsent` / `replace(revision)` — tabs converge on
 * one key; concurrent rotations yield one generation. README.md §3
 */

/** AES-256-GCM key material accepted by the keyring: Web `CryptoKey` or raw 32-byte key. */
export type StorageKey = CryptoKey | Uint8Array

export interface KeyringKeyRecord<K extends StorageKey = CryptoKey> {
  kid: string
  generation: number
  createdAt: number
  key: K
}

export interface KeyringState<K extends StorageKey = CryptoKey> {
  /** Monotonic CAS revision; bumped on every persisted mutation. */
  revision: number
  currentKid: string
  nextGeneration: number
  keys: KeyringKeyRecord<K>[]
}

export interface KeyringPort<K extends StorageKey = CryptoKey> {
  /** Load the persisted ring, or null when none exists yet. */
  load: () => Promise<KeyringState<K> | null>
  /** Atomically persist `candidate` only when nothing exists; returns the winner. */
  createIfAbsent: (candidate: KeyringState<K>) => Promise<KeyringState<K>>
  /** Atomic compare-and-swap on `revision`; false when another writer won. */
  replace: (expectedRevision: number, next: KeyringState<K>) => Promise<boolean>
}

export interface KeyringOptions<K extends StorageKey = CryptoKey> {
  port: KeyringPort<K>
  /** Defaults to crypto-sdk `generateAes256Key({ extractable: false })`. */
  generateKey?: () => Promise<K>
  randomBytes?: (length: number) => Uint8Array
  now?: () => number
  crypto?: CryptoProviderInput
  /** Bounded CAS retries for rotate / retire. Default 5. */
  maxConflictRetries?: number
}

export interface KeyringKeyInfo {
  kid: string
  generation: number
  createdAt: number
  isCurrent: boolean
}

export interface RotateResult {
  kid: string
  generation: number
  /** False when another writer had already rotated (this call adopted its key). */
  rotated: boolean
}

const DEFAULT_MAX_CONFLICT_RETRIES = 5

function isCryptoKeyLike(value: unknown): value is CryptoKey {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { type?: unknown; algorithm?: unknown; usages?: unknown }
  return (
    candidate.type === 'secret' &&
    typeof candidate.algorithm === 'object' &&
    candidate.algorithm !== null &&
    Array.isArray(candidate.usages)
  )
}

function assertAesKey(value: unknown, context: string): StorageKey {
  if (value instanceof Uint8Array) {
    if (value.length !== 32) {
      throw new StorageError('corrupt', {
        operation: 'keyring-load',
        reason: `${context}-invalid-key`,
      })
    }
    return value
  }
  if (!isCryptoKeyLike(value)) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: `${context}-not-a-key` })
  }
  // 持久化的 Web 根 key 必须保持 non-extractable：否则旧可导出主密钥的状态回放 / 被替换
  // 后仍可被接受（新装生成路径已保证 extractable:false）。raw-key adapter 走上面的分支。
  if (value.extractable !== false) {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: `${context}-extractable-key`,
    })
  }
  const algorithm = value.algorithm as { name?: unknown; length?: unknown }
  const usages = value.usages as unknown[]
  if (
    algorithm.name !== 'AES-GCM' ||
    algorithm.length !== 256 ||
    !usages.includes('encrypt') ||
    !usages.includes('decrypt')
  ) {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: `${context}-invalid-key`,
    })
  }
  return value
}

/** Validate a persisted keyring state; fail-closed on any malformed shape. */
export function assertKeyringState<K extends StorageKey = CryptoKey>(
  value: unknown,
): KeyringState<K> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'not-an-object' })
  }
  const state = value as Partial<KeyringState<StorageKey>>
  if (
    typeof state.revision !== 'number' ||
    !Number.isSafeInteger(state.revision) ||
    state.revision < 1
  ) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-revision' })
  }
  if (typeof state.currentKid !== 'string' || !state.currentKid) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-current-kid' })
  }
  if (
    typeof state.nextGeneration !== 'number' ||
    !Number.isSafeInteger(state.nextGeneration) ||
    state.nextGeneration < 2
  ) {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: 'invalid-next-generation',
    })
  }
  if (!Array.isArray(state.keys) || state.keys.length === 0) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'empty-keys' })
  }

  const kids = new Set<string>()
  const generations = new Set<number>()
  let maxGeneration = 0
  const keys: KeyringKeyRecord<StorageKey>[] = []
  for (const entry of state.keys as unknown[]) {
    if (typeof entry !== 'object' || entry === null) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-key-entry' })
    }
    const record = entry as Partial<KeyringKeyRecord<StorageKey>>
    if (typeof record.kid !== 'string' || typeof record.generation !== 'number') {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-key-entry' })
    }
    try {
      assertKid(record.kid)
    } catch {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-kid' })
    }
    if (kids.has(record.kid)) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'duplicate-kid' })
    }
    if (!Number.isSafeInteger(record.generation) || record.generation < 1) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-generation' })
    }
    if (generations.has(record.generation)) {
      throw new StorageError('corrupt', {
        operation: 'keyring-load',
        reason: 'duplicate-generation',
      })
    }
    if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-created-at' })
    }
    keys.push({
      kid: record.kid,
      generation: record.generation,
      createdAt: record.createdAt,
      key: assertAesKey(record.key, 'entry'),
    })
    kids.add(record.kid)
    generations.add(record.generation)
    maxGeneration = Math.max(maxGeneration, record.generation)
  }

  if (!kids.has(state.currentKid)) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'current-kid-missing' })
  }
  if (state.nextGeneration !== maxGeneration + 1) {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: 'next-generation-mismatch',
    })
  }

  return {
    revision: state.revision,
    currentKid: state.currentKid,
    nextGeneration: state.nextGeneration,
    keys: keys as KeyringKeyRecord<K>[],
  }
}

function toStorageError(error: unknown, operation: StorageError['operation']): StorageError {
  if (isStorageError(error)) return error
  if (isCryptoError(error)) {
    if (error.code === 'unsupported') return new StorageError('unsupported', { operation })
    if (error.code === 'key-unavailable') return new StorageError('missing-key', { operation })
    return new StorageError('invalid-input', { operation })
  }
  return new StorageError('unavailable', { operation })
}

function formatKid(generation: number, bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return `k${generation}-${hex}`
}

export class Keyring<K extends StorageKey = CryptoKey> {
  private stateValue: KeyringState<K>
  private disposed = false
  private readonly port: KeyringPort<K>
  private readonly generateKeyFn: () => Promise<K>
  private readonly randomBytesFn: (length: number) => Uint8Array
  private readonly nowFn: () => number
  private readonly maxConflictRetries: number

  private constructor(
    options: KeyringOptions<K>,
    state: KeyringState<K>,
    defaults: {
      generateKey: () => Promise<K>
      randomBytes: (length: number) => Uint8Array
      now: () => number
    },
  ) {
    this.port = options.port
    this.generateKeyFn = options.generateKey ?? defaults.generateKey
    this.randomBytesFn = options.randomBytes ?? defaults.randomBytes
    this.nowFn = options.now ?? defaults.now
    this.maxConflictRetries = options.maxConflictRetries ?? DEFAULT_MAX_CONFLICT_RETRIES
    this.stateValue = state
  }

  /**
   * Load the keyring or create its first generation. Atomic across tabs via
   * `KeyringPort.createIfAbsent`; if another tab won, its state is adopted and
   * the locally generated candidate key is discarded.
   */
  static async open<K extends StorageKey = CryptoKey>(
    options: KeyringOptions<K>,
  ): Promise<Keyring<K>> {
    const generateKeyFn =
      options.generateKey ??
      (() => generateAes256Key({ extractable: false, crypto: options.crypto }) as Promise<K>)
    const randomBytesFn =
      options.randomBytes ?? ((length: number) => randomBytes(length, { crypto: options.crypto }))
    const nowFn = options.now ?? (() => Date.now())
    const defaults = { generateKey: generateKeyFn, randomBytes: randomBytesFn, now: nowFn }

    let loaded: KeyringState<K> | null
    try {
      loaded = await options.port.load()
    } catch (error) {
      throw toStorageError(error, 'keyring-load')
    }
    if (loaded !== null) {
      return new Keyring(options, assertKeyringState<K>(loaded), defaults)
    }

    let key: K
    try {
      key = await generateKeyFn()
    } catch (error) {
      throw toStorageError(error, 'keyring-load')
    }

    let candidate: KeyringState<K>
    try {
      const generation = 1
      const kid = formatKid(generation, randomBytesFn(8))
      assertKid(kid)
      candidate = {
        revision: 1,
        currentKid: kid,
        nextGeneration: generation + 1,
        keys: [{ kid, generation, createdAt: nowFn(), key }],
      }
    } catch (error) {
      throw toStorageError(error, 'keyring-load')
    }

    let winner: KeyringState<K>
    try {
      winner = await options.port.createIfAbsent(candidate)
    } catch (error) {
      throw toStorageError(error, 'keyring-load')
    }
    return new Keyring(options, assertKeyringState<K>(winner), defaults)
  }

  /**
   * Build a keyring from an already loaded + validated state without touching
   * the port (sync adapters such as the miniapp file keyring restore the ring
   * synchronously on cold start). The state is re-validated before use.
   */
  static restore<K extends StorageKey = CryptoKey>(
    options: KeyringOptions<K>,
    state: KeyringState<K>,
  ): Keyring<K> {
    const generateKeyFn =
      options.generateKey ??
      (() => generateAes256Key({ extractable: false, crypto: options.crypto }) as Promise<K>)
    const randomBytesFn =
      options.randomBytes ?? ((length: number) => randomBytes(length, { crypto: options.crypto }))
    const nowFn = options.now ?? (() => Date.now())
    return new Keyring(options, assertKeyringState<K>(state), {
      generateKey: generateKeyFn,
      randomBytes: randomBytesFn,
      now: nowFn,
    })
  }

  private assertUsable(operation: StorageError['operation']): void {
    if (this.disposed) {
      throw new StorageError('missing-key', { operation, reason: 'keyring-disposed' })
    }
  }

  /** Current ring snapshot (treat as read-only; key handles are live). */
  get state(): KeyringState<K> {
    return this.stateValue
  }

  get currentKid(): string {
    return this.stateValue.currentKid
  }

  get currentGeneration(): number {
    return this.keyRecord(this.stateValue.currentKid).generation
  }

  currentKey(): K {
    this.assertUsable('vault-get')
    return this.keyRecord(this.stateValue.currentKid).key
  }

  private keyRecord(kid: string): KeyringKeyRecord<K> {
    const record = this.stateValue.keys.find((entry) => entry.kid === kid)
    if (!record) {
      throw new StorageError('missing-key', {
        operation: 'vault-get',
        kid,
        reason: 'kid-not-in-keyring',
      })
    }
    return record
  }

  /** Resolve a key by kid; undefined when the generation was retired/unknown. */
  getKey(kid: string): K | undefined {
    if (this.disposed) return undefined
    return this.stateValue.keys.find((entry) => entry.kid === kid)?.key
  }

  /**
   * Reload the persisted ring so another tab's rotation / retire becomes
   * visible in this context. Adopts newer revisions; a missing persisted ring is
   * a `missing-key` error (the persisted state is the source of truth).
   */
  async refresh(): Promise<KeyringState<K>> {
    this.assertUsable('keyring-load')
    let loaded: KeyringState<K> | null
    try {
      loaded = await this.port.load()
    } catch (error) {
      throw toStorageError(error, 'keyring-load')
    }
    if (loaded === null) {
      throw new StorageError('missing-key', {
        operation: 'keyring-load',
        reason: 'keyring-missing',
      })
    }
    const state = assertKeyringState<K>(loaded)
    if (state.revision >= this.stateValue.revision) this.stateValue = state
    return this.stateValue
  }

  /**
   * Resolve a key by kid after refreshing from the port. Refreshing on every
   * resolve is what makes another tab's rotation visible (new kid) and its
   * retirement authoritative (old kid rejected) without relying on
   * BroadcastChannel messages. Undefined when the kid is unknown / retired.
   */
  async resolveKey(kid: string): Promise<K | undefined> {
    if (this.disposed) return undefined
    await this.refresh()
    return this.getKey(kid)
  }

  list(): KeyringKeyInfo[] {
    return this.stateValue.keys
      .map((entry) => ({
        kid: entry.kid,
        generation: entry.generation,
        createdAt: entry.createdAt,
        isCurrent: entry.kid === this.stateValue.currentKid,
      }))
      .sort((a, b) => a.generation - b.generation)
  }

  /**
   * Create the next generation and make it current (CAS loop). Old keys are
   * kept for dual read. If another tab rotated first, adopts its current key
   * and returns `rotated: false` — concurrent rotations yield one generation.
   */
  async rotate(): Promise<RotateResult> {
    this.assertUsable('keyring-rotate')
    const observedCurrentKid = this.stateValue.currentKid
    const generation = this.stateValue.nextGeneration
    const createdAt = this.nowFn()

    let key: K
    let kid: string
    try {
      key = await this.generateKeyFn()
      kid = formatKid(generation, this.randomBytesFn(8))
      assertKid(kid)
    } catch (error) {
      throw toStorageError(error, 'keyring-rotate')
    }

    let state = this.stateValue
    for (let attempt = 0; attempt < this.maxConflictRetries; attempt += 1) {
      const next: KeyringState<K> = {
        revision: state.revision + 1,
        currentKid: kid,
        nextGeneration: generation + 1,
        keys: [...state.keys, { kid, generation, createdAt, key }],
      }
      // 持久化前校验候选（含重复 kid / generation / key 形状）；坏随机源或外部注入的
      // 状态不能写进 keyring 让下次加载才炸。
      assertKeyringState<K>(next)
      let persisted: boolean
      try {
        persisted = await this.port.replace(state.revision, next)
      } catch (error) {
        throw toStorageError(error, 'keyring-rotate')
      }
      if (persisted) {
        this.stateValue = next
        return { kid, generation, rotated: true }
      }

      let latest: KeyringState<K> | null
      try {
        latest = await this.port.load()
      } catch (error) {
        throw toStorageError(error, 'keyring-rotate')
      }
      if (latest === null) {
        throw new StorageError('missing-key', {
          operation: 'keyring-rotate',
          reason: 'keyring-missing',
        })
      }
      this.stateValue = assertKeyringState<K>(latest)
      if (this.stateValue.currentKid !== observedCurrentKid) {
        const winner = this.keyRecord(this.stateValue.currentKid)
        return { kid: winner.kid, generation: winner.generation, rotated: false }
      }
      state = this.stateValue
    }
    throw new StorageError('keyring-conflict', { operation: 'keyring-rotate' })
  }

  /**
   * Remove a non-current generation from the ring (after its records have been
   * re-encrypted / retired). Idempotent; refuses to retire the current key.
   */
  async retire(kid: string): Promise<void> {
    this.assertUsable('keyring-retire')
    if (kid === this.stateValue.currentKid) {
      throw new StorageError('invalid-input', {
        operation: 'keyring-retire',
        reason: 'cannot-retire-current',
        kid,
      })
    }
    if (!this.stateValue.keys.some((entry) => entry.kid === kid)) return

    let state = this.stateValue
    for (let attempt = 0; attempt < this.maxConflictRetries; attempt += 1) {
      const next: KeyringState<K> = {
        revision: state.revision + 1,
        currentKid: state.currentKid,
        nextGeneration: state.nextGeneration,
        keys: state.keys.filter((entry) => entry.kid !== kid),
      }
      let persisted: boolean
      try {
        persisted = await this.port.replace(state.revision, next)
      } catch (error) {
        throw toStorageError(error, 'keyring-retire')
      }
      if (persisted) {
        // 已退役的 raw key 不再使用：落盘成功后立即零化，避免旧快照/外部引用继续可用。
        for (const entry of state.keys) {
          if (entry.kid === kid && entry.key instanceof Uint8Array) zeroizeBytes(entry.key)
        }
        this.stateValue = next
        return
      }
      let latest: KeyringState<K> | null
      try {
        latest = await this.port.load()
      } catch (error) {
        throw toStorageError(error, 'keyring-retire')
      }
      if (latest === null) {
        throw new StorageError('missing-key', {
          operation: 'keyring-retire',
          reason: 'keyring-missing',
        })
      }
      this.stateValue = assertKeyringState<K>(latest)
      if (this.stateValue.currentKid === kid) {
        throw new StorageError('invalid-input', {
          operation: 'keyring-retire',
          reason: 'cannot-retire-current',
          kid,
        })
      }
      if (!this.stateValue.keys.some((entry) => entry.kid === kid)) return
      state = this.stateValue
    }
    throw new StorageError('keyring-conflict', { operation: 'keyring-retire' })
  }

  /**
   * Drop all in-memory key handles. The keyring becomes unusable; persistent
   * state is untouched. Raw `Uint8Array` keys are best-effort zeroized in place
   * before dropping references (Web `CryptoKey` is non-extractable, so dropping
   * the handle is all JS can do). Call on logout / app hide / vault close.
   */
  clearMemory(): void {
    for (const entry of this.stateValue.keys) {
      if (entry.key instanceof Uint8Array) zeroizeBytes(entry.key)
    }
    this.stateValue = {
      revision: this.stateValue.revision,
      currentKid: this.stateValue.currentKid,
      nextGeneration: this.stateValue.nextGeneration,
      keys: [],
    }
    this.disposed = true
  }
}

/** Best-effort zeroization for raw byte buffers owned by callers/adapters. */
export function zeroizeBytes(bytes: Uint8Array): void {
  if (bytes instanceof Uint8Array) bytes.fill(0)
}
