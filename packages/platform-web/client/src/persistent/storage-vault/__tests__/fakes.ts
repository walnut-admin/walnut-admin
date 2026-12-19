import type { KeyringState, VaultStoragePort } from '@walnut/storage-sdk'
import type { WebLockRunner, WebVaultKeyringPort } from '../web'
import { aesGcmEncrypt, bytesToBase64, concatBytes, generateAes256Key } from '@walnut/crypto-sdk'

/**
 * Test doubles for the Web storage vault adapter — no real secrets, no DOM / IndexedDB.
 * Owned by platform-web/client after the Web adapter moved out of storage-sdk.
 */

export interface MemoryStorage extends VaultStoragePort {
  readonly map: Map<string, string>
  /** When true the next `setItem` throws (simulates QuotaExceededError). */
  failSet: boolean
  /** When set, `setItem` stores a transformed value (simulates readback mismatch). */
  tamperOnSet: ((key: string, value: string) => string) | null
}

export function createMemoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const map = new Map<string, string>(Object.entries(initial))
  const storage: MemoryStorage = {
    map,
    failSet: false,
    tamperOnSet: null,
    get length() {
      return map.size
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null
    },
    setItem(key: string, value: string) {
      if (storage.failSet) throw new Error('QuotaExceededError')
      map.set(key, storage.tamperOnSet ? storage.tamperOnSet(key, value) : value)
    },
    removeItem(key: string) {
      map.delete(key)
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
  }
  return storage
}

export interface SharedKeyringStore {
  keyring: KeyringState | null
  legacyKey: CryptoKey | null
  keyringWrites: number
  legacyDeletes: number
}

export function createSharedKeyringStore(
  init: Partial<Pick<SharedKeyringStore, 'keyring' | 'legacyKey'>> = {},
): SharedKeyringStore {
  return {
    keyring: init.keyring ?? null,
    legacyKey: init.legacyKey ?? null,
    keyringWrites: 0,
    legacyDeletes: 0,
  }
}

function cloneState(state: KeyringState): KeyringState {
  return { ...state, keys: state.keys.map((entry) => ({ ...entry })) }
}

/**
 * In-memory implementation of the IDB-backed `WebVaultKeyringPort` contract,
 * with the same atomicity semantics: `createIfAbsent` / `replace` run as if in
 * a single readwrite IDB transaction.
 */
export function createMemoryKeyringPort(shared: SharedKeyringStore): WebVaultKeyringPort {
  return {
    async load() {
      return shared.keyring === null ? null : cloneState(shared.keyring)
    },
    async createIfAbsent(candidate) {
      if (shared.keyring !== null) return cloneState(shared.keyring)
      shared.keyring = cloneState(candidate)
      shared.keyringWrites += 1
      return cloneState(shared.keyring)
    },
    async replace(expectedRevision, next) {
      if (shared.keyring === null || shared.keyring.revision !== expectedRevision) return false
      shared.keyring = cloneState(next)
      shared.keyringWrites += 1
      return true
    },
    async loadLegacyKey() {
      return shared.legacyKey
    },
    async deleteLegacyKey() {
      shared.legacyKey = null
      shared.legacyDeletes += 1
    },
  }
}

/** Old `enhancedAesGcmLocalStorage` ciphertext: base64(iv | ct | tag), no AAD. */
export async function encodeLegacyValue(key: CryptoKey, plaintext: string): Promise<string> {
  const { iv, ct, tag } = await aesGcmEncrypt({ key, plaintext })
  return bytesToBase64(concatBytes(iv, ct, tag))
}

/** Old master key: extractable AES-256-GCM (the thing migration must replace). */
export function createLegacyMasterKey(): Promise<CryptoKey> {
  return generateAes256Key({ extractable: true })
}

/**
 * Gate a key factory so two callers both reach `generateKey` before either
 * continues — reproduces the multi-tab first-start race deterministically.
 */
export function createGatedKeyFactory() {
  let calls = 0
  let releaseBoth!: () => void
  const bothRequested = new Promise<void>((resolve) => {
    releaseBoth = resolve
  })
  const candidates: CryptoKey[] = []
  const generateKey = async () => {
    calls += 1
    const candidate = await generateAes256Key({ extractable: false })
    candidates.push(candidate)
    if (calls === 2) releaseBoth()
    await bothRequested
    return candidate
  }
  return { generateKey, candidates, calls: () => calls }
}

/** Serial lock runner that mimics `navigator.locks` across two vault instances. */
export function createSharedLock(): WebLockRunner {
  let tail: Promise<void> = Promise.resolve()
  return <T>(_name: string, run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run, run)
    tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}
