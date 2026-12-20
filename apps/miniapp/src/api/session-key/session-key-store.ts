import type {
  P256PrivateKeyInput,
  P256PrivateKeyJwk,
  P256Provider,
} from '@walnut/crypto-sdk/p256-purejs'
import type {
  PendingSessionKeyRotation,
  SessionKeyStorePort,
  SessionKeyStoreWriteResult,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import type { KeyValueStorage } from '@/utils/storage'
import { SessionKeyError } from '@walnut/session-key-sdk/errors'
import {
  prepareStorageVault,
  SESSION_KEY_STORAGE_KEY,
  wxEncryptedStorage,
} from '@/utils/storage-crypto'

/**
 * 小程序会话 P-256 私钥封存槽（`SessionKeyStorePort`；独立于设备 RSA / AT / RT 槽）。
 * 句柄不落盘：写盘前 `exportPrivateKeyJwk` → 整条 JSON 交 `wxEncryptedStorage`（AES-GCM + AAD）；
 * 读盘 `importPrivateKeyJwk` 并交叉校验 spki / fp / kid。损坏 → key-lost（不静默换新 key）。
 * 诚实边界：小程序无 OS Keystore / non-extractable，JS 内存私钥可导出；封存槽只防 storage 快照。
 * 读写经单实例 Promise 队列串行；`delete` / `listSids` 对损坏槽容错（重登清收）。
 */

const STORE_VERSION = 1

/** 落盘记录（公开事实 + 封存的私钥 JWK；无 material 句柄）。 */
interface SealedSessionKeyRotation {
  kid: string
  alg: 'ES256'
  spki: string
  fp: string
  createdAt: number
  expiresAt: number
  previousKid: string
  startedAt: number
  jwk: P256PrivateKeyJwk
}

interface SealedSessionKeyRecord {
  v: 1
  sid: string
  kid: string
  alg: 'ES256'
  spki: string
  fp: string
  createdAt: number
  expiresAt: number
  state?: 'pending' | 'active'
  jwk: P256PrivateKeyJwk
  rotation?: SealedSessionKeyRotation
}

interface SealedStoreFile {
  v: typeof STORE_VERSION
  records: Record<string, SealedSessionKeyRecord>
}

export interface MiniAppSessionKeyStoreOptions {
  /** 注入的 P-256 provider（默认运行期用 pure-JS / noble provider）。 */
  provider: P256Provider
  /** 注入存储（单测用内存实现）；缺省 = `wxEncryptedStorage`（AES-256-GCM + AAD）。 */
  storage?: KeyValueStorage
  /** 记录 storage key（缺省 `WALNUT_MINI_SESSION_KEY_STORE`；与设备 RSA 槽分开）。 */
  storageKey?: string
  /** 读写前预热加密 vault；缺省 `prepareStorageVault`。返回 false → `store-unavailable`。 */
  prepare?: () => Promise<boolean>
}

function keyLost(reason: string): SessionKeyError {
  return new SessionKeyError('key-lost', '[miniapp] session key store record is corrupt', {
    operation: 'load',
    reason,
    retryable: false,
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPrivateHandleLike(value: unknown): value is P256PrivateKeyInput {
  return isRecord(value) && value.type === 'private' && typeof value.kind === 'string'
}

function parseFile(raw: string | null): SealedStoreFile {
  if (raw === null) return { v: STORE_VERSION, records: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw keyLost('store-json-invalid')
  }
  if (!isRecord(parsed) || parsed.v !== STORE_VERSION || !isRecord(parsed.records)) {
    throw keyLost('store-shape-invalid')
  }
  return parsed as unknown as SealedStoreFile
}

function copyWriteResult(record: StoredSessionKey, created: boolean): SessionKeyStoreWriteResult {
  return { record, created }
}

/**
 * 创建会话 P-256 私钥封存槽。
 */
export function createMiniAppSessionKeyStore(
  options: MiniAppSessionKeyStoreOptions,
): SessionKeyStorePort {
  const provider = options.provider
  const storage: KeyValueStorage = options.storage ?? wxEncryptedStorage
  const storageKey = options.storageKey ?? SESSION_KEY_STORAGE_KEY
  const prepare = options.prepare ?? prepareStorageVault

  let queue: Promise<unknown> = Promise.resolve()

  /** 串行化所有读写（单实例原子；读-改-写之间不让出事件循环给同类操作）。 */
  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function ensureReady(): Promise<void> {
    let ready = false
    try {
      ready = await prepare()
    } catch {
      ready = false
    }
    if (!ready) {
      throw new SessionKeyError(
        'store-unavailable',
        '[miniapp] session key store vault is not ready',
        { operation: 'load', reason: 'vault-unavailable', retryable: true },
      )
    }
  }

  function readFile(): SealedStoreFile {
    return parseFile(storage.getItem(storageKey))
  }

  function writeFile(file: SealedStoreFile): void {
    if (Object.keys(file.records).length === 0) {
      storage.removeItem(storageKey)
      return
    }
    const written = storage.setItem(storageKey, JSON.stringify(file))
    if (!written) {
      throw new SessionKeyError('store-unavailable', '[miniapp] session key store write failed', {
        operation: 'load',
        reason: 'write-failed',
        retryable: true,
      })
    }
  }

  async function sealMaterial(material: unknown): Promise<P256PrivateKeyJwk> {
    if (!isPrivateHandleLike(material)) {
      throw keyLost('material-invalid')
    }
    let jwk: P256PrivateKeyJwk
    try {
      jwk = await provider.exportPrivateKeyJwk(material)
    } catch {
      throw keyLost('material-export-failed')
    }
    if (!isRecord(jwk) || typeof jwk.d !== 'string' || jwk.d === '') {
      throw keyLost('material-export-failed')
    }
    return jwk
  }

  async function sealRecord(record: StoredSessionKey): Promise<SealedSessionKeyRecord> {
    const jwk = await sealMaterial(record.material)
    let rotation: SealedSessionKeyRotation | undefined
    if (record.rotation !== undefined) {
      const candidate = record.rotation
      rotation = {
        kid: candidate.kid,
        alg: candidate.alg,
        spki: candidate.spki,
        fp: candidate.fp,
        createdAt: candidate.createdAt,
        expiresAt: candidate.expiresAt,
        previousKid: candidate.previousKid,
        startedAt: candidate.startedAt,
        jwk: await sealMaterial(candidate.material),
      }
    }
    return {
      v: 1,
      sid: record.sid,
      kid: record.kid,
      alg: record.alg,
      spki: record.spki,
      fp: record.fp,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      ...(record.state === undefined ? {} : { state: record.state }),
      jwk,
      ...(rotation === undefined ? {} : { rotation }),
    }
  }

  async function unsealMaterial(
    jwk: unknown,
    expected: { spki: unknown; fp: unknown; kid: unknown },
  ): Promise<unknown> {
    if (!isRecord(jwk)) throw keyLost('sealed-jwk-invalid')
    let handle: P256PrivateKeyInput
    try {
      handle = await provider.importPrivateKeyJwk(jwk)
    } catch {
      throw keyLost('sealed-jwk-import-failed')
    }
    const handleRecord = handle as unknown as Record<string, unknown>
    const publicKey = isRecord(handleRecord.publicKey) ? handleRecord.publicKey : undefined
    if (
      publicKey === undefined ||
      publicKey.spki !== expected.spki ||
      publicKey.fp !== expected.fp ||
      publicKey.kid !== expected.kid
    ) {
      throw keyLost('sealed-public-facts-mismatch')
    }
    return handle
  }

  async function openRecord(sealed: SealedSessionKeyRecord): Promise<StoredSessionKey> {
    if (!isRecord(sealed)) throw keyLost('record-invalid')
    const material = await unsealMaterial(sealed.jwk, {
      spki: sealed.spki,
      fp: sealed.fp,
      kid: sealed.kid,
    })
    let rotation: PendingSessionKeyRotation | undefined
    if (sealed.rotation !== undefined) {
      if (!isRecord(sealed.rotation)) throw keyLost('rotation-invalid')
      const candidate = sealed.rotation
      rotation = {
        kid: candidate.kid,
        alg: candidate.alg,
        spki: candidate.spki,
        fp: candidate.fp,
        createdAt: candidate.createdAt,
        expiresAt: candidate.expiresAt,
        previousKid: candidate.previousKid,
        startedAt: candidate.startedAt,
        material: await unsealMaterial(candidate.jwk, {
          spki: candidate.spki,
          fp: candidate.fp,
          kid: candidate.kid,
        }),
      }
    }
    // 其余字段原样交回 manager 的 `validateStoredSessionKey` 做一致性判定（非法 → key-lost）。
    return {
      v: sealed.v,
      sid: sealed.sid,
      kid: sealed.kid,
      alg: sealed.alg,
      spki: sealed.spki,
      fp: sealed.fp,
      createdAt: sealed.createdAt,
      expiresAt: sealed.expiresAt,
      material,
      ...(sealed.state === undefined ? {} : { state: sealed.state }),
      ...(rotation === undefined ? {} : { rotation }),
    }
  }

  return {
    load(sid: string): Promise<StoredSessionKey | null> {
      return serialize(async () => {
        await ensureReady()
        const file = readFile()
        const sealed = file.records[sid]
        if (sealed === undefined) return null
        return openRecord(sealed)
      })
    },

    saveIfAbsent(record: StoredSessionKey): Promise<SessionKeyStoreWriteResult> {
      return serialize(async () => {
        await ensureReady()
        const file = readFile()
        const existing = file.records[record.sid]
        if (existing !== undefined) {
          return copyWriteResult(await openRecord(existing), false)
        }
        const sealed = await sealRecord(record)
        file.records[record.sid] = sealed
        writeFile(file)
        return copyWriteResult(record, true)
      })
    },

    replace(expectedKid: string, next: StoredSessionKey): Promise<boolean> {
      return serialize(async () => {
        await ensureReady()
        const file = readFile()
        const existing = file.records[next.sid]
        if (existing === undefined || existing.kid !== expectedKid) return false
        file.records[next.sid] = await sealRecord(next)
        writeFile(file)
        return true
      })
    },

    delete(sid: string): Promise<void> {
      return serialize(async () => {
        await ensureReady()
        let raw: string | null
        try {
          raw = storage.getItem(storageKey)
        } catch {
          raw = null
        }
        if (raw === null) return
        let file: SealedStoreFile
        try {
          file = parseFile(raw)
        } catch {
          // 损坏槽：整个键只有会话私钥记录，直接清掉（用于重登 / 丢钥清收）。
          storage.removeItem(storageKey)
          return
        }
        if (file.records[sid] === undefined) return
        delete file.records[sid]
        writeFile(file)
      })
    },

    listSids(): Promise<string[]> {
      return serialize(async () => {
        await ensureReady()
        let raw: string | null
        try {
          raw = storage.getItem(storageKey)
        } catch {
          raw = null
        }
        if (raw === null) return []
        try {
          return Object.keys(parseFile(raw).records)
        } catch {
          // 损坏槽无法枚举：清掉后按空处理（调用方是 clear / clearAllExcept 清理路径）。
          storage.removeItem(storageKey)
          return []
        }
      })
    },
  }
}
