import type { KeyringOptions, KeyringPort, KeyringState } from '@walnut/storage-sdk'
import type { SyncRandomSource } from './random-pool'
import type { KeyValueStorage } from './storage'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import {
  assertKeyringState,
  assertKid,
  assertRecordKey,
  buildRecordAad,
  encodeRecord,
  isEncodedRecord,
  Keyring,
  MAX_PLAINTEXT_BYTES,
  parseRecord,
  STORAGE_RECORD_ALG,
  STORAGE_RECORD_VERSION,
  StorageError,
} from '@walnut/storage-sdk'
import { getRuntimeStateSlot } from '@/runtime-state'
import {
  aesGcmDecrypt,
  aesGcmOpenParts,
  aesGcmSealParts,
  base64ToBytes,
  bytesToBase64,
} from './aes-gcm'
import { utf8Bytes } from './hmac-sha256'
import { createSyncRandomSource } from './random-pool'
import { wxStorage } from './storage'

/**
 * 小程序凭据存储加密层（storage-sdk v2）：记录 `encodeRecord`/`parseRecord` + `buildRecordAad`
 * （namespace + 存储键 + kid）+ raw 32B key 的 `Keyring`（wx.getRandomValues 生成；keyring 状态落
 * `walnut-mini-vault.keyring`，回读校验；旧 v1 key 文件只读保留）。旧 v1 `WALNUT_MINI_ENC_V1:` 值
 * 双读并迁移为 v2；旧明文仅在 vault 可用且写后回读成功时迁移并返回，否则 fail-closed 返回 null
 * 且**不删除**旧值（恢复后下次读取重试）；新写只写 v2，永不写明文。同步 API 用纯 JS AES-GCM
 * （支持 AAD）；storage-sdk `sealRecord`/`openRecord`（Promise）仅测试互操作对拍。
 * 密钥边界不变：raw key / 密文同在小程序沙箱（文件 + wx storage），防「只拿到 storage 快照」，
 * 不是 OS Keystore 级隔离；存储键语义（AT / RT / signKey）不变。
 */

export const ENCRYPTED_VALUE_PREFIX = 'WALNUT_MINI_ENC_V1:'
/** 旧 v1 文件密钥（64 hex）；新安装不再写，旧安装只读并迁入 keyring。 */
export const VAULT_KEY_FILE_NAME = 'walnut-mini-vault.key'
/** storage-sdk v2 keyring 状态文件（JSON：revision / kid / generation / raw key hex）。 */
export const VAULT_KEYRING_FILE_NAME = 'walnut-mini-vault.keyring'
/** v2 记录 AAD 域（记录 / AAD 的 namespace）。 */
export const STORAGE_NAMESPACE = 'walnut-miniapp.credential-store'
const KEY_HEX_RE = /^[0-9a-f]{64}$/
const STORED_KEYRING_VERSION = 1

export interface VaultHost {
  readKeyHex: () => string | null
  writeKeyHex: (hex: string) => boolean
  /** 新 keyring 状态文件（stdlib JSON）；缺失返回 null，读失败可抛（vault 会 fail-closed）。 */
  readKeyring: () => string | null
  /** 写 keyring 状态文件；实现方必须做回读校验，返回是否确实落盘。 */
  writeKeyring: (json: string) => boolean
  randomBytes: (length: number) => Promise<Uint8Array | null>
}

export interface StorageVault {
  prepare: () => Promise<boolean>
  /** 用当前 kid 加密为 storage-sdk v2 记录（含 AAD）；未就绪 / 失败返回 null。 */
  encrypt: (recordKey: string, plaintext: string) => string | null
  /** 读 v2 记录（按记录 kid 找 key；AAD 绑定 recordKey）；失败返回 null（不抛）。 */
  decrypt: (recordKey: string, encoded: string) => string | null
  /** 旧 v1（`WALNUT_MINI_ENC_V1:` 之后的部分）解密；旧 key 缺失 / 损坏返回 null。 */
  decryptLegacy: (encoded: string) => string | null
  /** 轮换根密钥（保留旧 generation 供双读）；新写使用新 kid。 */
  rotate: () => Promise<boolean>
  currentKid: () => string | null
}

export interface EncryptedStorage extends KeyValueStorage {
  /** 尽力批量迁移旧明文 / v1 值（读取即迁移）；返回各状态计数。 */
  migrateLegacyKeys: (keys: readonly string[]) => {
    migrated: number
    failed: number
    missing: number
  }
}

interface StoredKeyringKey {
  kid: string
  generation: number
  createdAt: number
  keyHex: string
}

interface StoredKeyringState {
  v: typeof STORED_KEYRING_VERSION
  revision: number
  currentKid: string
  nextGeneration: number
  keys: StoredKeyringKey[]
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    const value = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
    if (!Number.isFinite(value)) return null
    bytes[index] = value
  }
  return bytes
}

function keyringPath(): string | null {
  try {
    const base = wx.env?.USER_DATA_PATH
    if (typeof base !== 'string' || base.length === 0) return null
    return `${base}/${VAULT_KEYRING_FILE_NAME}`
  } catch {
    return null
  }
}

function legacyKeyPath(): string | null {
  try {
    const base = wx.env?.USER_DATA_PATH
    if (typeof base !== 'string' || base.length === 0) return null
    return `${base}/${VAULT_KEY_FILE_NAME}`
  } catch {
    return null
  }
}

function isMissingFileError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  // 真机 / DevTools 文案不同：真机多为 `no such file or directory`，微信 DevTools 2.x 为
  // `readFileSync:fail http://usr/walnut-mini-vault.keyring not found`；两者都必须按
  // 「首次安装（keyring 不存在）」处理，否则 keyring 永不生成、vault 永远 fail-closed。
  return /no such file|not exist|not found|ENOENT|does not exist/i.test(message)
}

/** wx 运行期 host：keyring / 旧 key 走 FileSystemManager 同步 API，随机数走 wx.getRandomValues。 */
export function createWxVaultHost(): VaultHost {
  return {
    readKeyHex() {
      const path = legacyKeyPath()
      if (path === null) return null
      try {
        const fs = wx.getFileSystemManager()
        const value: unknown = fs.readFileSync(path, 'utf8')
        return typeof value === 'string' && value.length > 0 ? value.trim().toLowerCase() : null
      } catch (error) {
        // 仅 ENOENT 视为“没有旧 key 文件”；其它读错误不能当缺失，否则会抢先建新
        // keyring，把旧 v1 数据永久留在不可读状态。由 loadLegacyKey 转成 fail-closed。
        if (isMissingFileError(error)) return null
        throw new Error('vault legacy key read failed')
      }
    },

    writeKeyHex(hex) {
      const path = legacyKeyPath()
      if (path === null) return false
      try {
        const fs = wx.getFileSystemManager()
        fs.writeFileSync(path, hex, 'utf8')
        const stored: unknown = fs.readFileSync(path, 'utf8')
        return typeof stored === 'string' && stored.trim().toLowerCase() === hex
      } catch {
        return false
      }
    },

    readKeyring() {
      const path = keyringPath()
      if (path === null) return null
      let value: unknown
      try {
        const fs = wx.getFileSystemManager()
        value = fs.readFileSync(path, 'utf8')
      } catch (error) {
        // 文件不存在 = 首次安装（可生成）；其它读错误必须抛给 vault（fail-closed，不能覆盖旧 keyring）。
        if (isMissingFileError(error)) return null
        throw new Error('vault keyring read failed')
      }
      if (typeof value !== 'string') throw new TypeError('vault keyring read failed')
      // 文件存在但为空 = 崩溃截断 / 损坏，**绝不能**当成首次安装（否则会生成新 keyring
      // 覆盖掉旧 key 的索引，旧 v2 凭据静默不可读）。fail-closed，交给上层报错且不覆盖。
      if (value.trim().length === 0) {
        throw new StorageError('corrupt', {
          operation: 'keyring-load',
          reason: 'empty-keyring-file',
        })
      }
      return value
    },

    writeKeyring(json) {
      const path = keyringPath()
      if (path === null) return false
      const tmpPath = `${path}.tmp`
      const backupPath = `${path}.bak`
      try {
        const fs = wx.getFileSystemManager()
        // 1) 尽力备份上一把 keyring（主文件仍完好时）；备份失败不阻断主写入。
        try {
          const previous: unknown = fs.readFileSync(path, 'utf8')
          if (typeof previous === 'string' && previous.trim().length > 0) {
            fs.writeFileSync(backupPath, previous, 'utf8')
            const backupReadback: unknown = fs.readFileSync(backupPath, 'utf8')
            if (backupReadback !== previous) {
              // 备份不完整也不影响随后 temp 回读 + rename 的主路径。
            }
          }
        } catch (backupError) {
          if (!isMissingFileError(backupError)) {
            // 备份失败（权限/配额等）不阻断：旧主文件在 rename 前仍完整保留。
          }
        }

        // 2) 先写临时文件并回读校验；此时主文件仍是上一把 keyring。
        fs.writeFileSync(tmpPath, json, 'utf8')
        const tmpReadback: unknown = fs.readFileSync(tmpPath, 'utf8')
        if (tmpReadback !== json) {
          try {
            fs.unlinkSync(tmpPath)
          } catch {
            // 清理失败不影响 fail-closed 返回值。
          }
          return false
        }

        // 3) 原子替换（renameSync 可用时）；旧平台不支持覆盖式 rename 时退回直接写，
        //    仍有 temp 回读与 .bak 备份兜底。
        let replaced = false
        if (typeof fs.renameSync === 'function') {
          try {
            fs.renameSync(tmpPath, path)
            replaced = true
          } catch {
            replaced = false
          }
        }
        if (!replaced) {
          fs.writeFileSync(path, json, 'utf8')
        }

        // 4) 最终回读确认（同时覆盖 rename/fallback 两种路径）。
        const stored: unknown = fs.readFileSync(path, 'utf8')
        if (stored !== json) return false
        try {
          if (typeof fs.unlinkSync === 'function') fs.unlinkSync(tmpPath)
        } catch {
          // rename 成功后 tmp 已不存在；忽略清理错误。
        }
        return true
      } catch {
        try {
          const fs = wx.getFileSystemManager()
          if (typeof fs.unlinkSync === 'function') fs.unlinkSync(tmpPath)
        } catch {
          // ignore
        }
        return false
      }
    },

    randomBytes(length) {
      return new Promise((resolve) => {
        try {
          if (typeof wx.getRandomValues !== 'function') {
            resolve(null)
            return
          }
          wx.getRandomValues({
            length,
            success: (result) => {
              const buffer = result?.randomValues
              if (!buffer || buffer.byteLength < length) {
                resolve(null)
                return
              }
              resolve(new Uint8Array(buffer.slice(0, length)))
            },
            fail: () => resolve(null),
          })
        } catch {
          resolve(null)
        }
      })
    },
  }
}

function serializeKeyring(state: KeyringState<Uint8Array>): string {
  const stored: StoredKeyringState = {
    v: STORED_KEYRING_VERSION,
    revision: state.revision,
    currentKid: state.currentKid,
    nextGeneration: state.nextGeneration,
    keys: state.keys.map((entry) => ({
      kid: entry.kid,
      generation: entry.generation,
      createdAt: entry.createdAt,
      keyHex: bytesToHex(entry.key),
    })),
  }
  return JSON.stringify(stored)
}

/** 解析 + 校验 keyring 文件；任何畸形 / 越界 / 坏 key 都抛 typed StorageError（不覆盖坏状态）。 */
function deserializeKeyring(raw: string): KeyringState<Uint8Array> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'malformed-json' })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'not-an-object' })
  }
  const stored = parsed as Partial<StoredKeyringState>
  if (stored.v !== STORED_KEYRING_VERSION) {
    throw new StorageError('version', { operation: 'keyring-load', reason: 'unsupported-version' })
  }
  if (!Array.isArray(stored.keys)) {
    throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-keys' })
  }
  const keys = stored.keys.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-key-entry' })
    }
    const record = entry as Partial<StoredKeyringKey>
    if (typeof record.keyHex !== 'string' || !KEY_HEX_RE.test(record.keyHex)) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-key-hex' })
    }
    const key = hexToBytes(record.keyHex)
    if (key === null || key.length !== AES_GCM_WIRE.KEY_LENGTH) {
      throw new StorageError('corrupt', { operation: 'keyring-load', reason: 'invalid-key-length' })
    }
    return {
      kid: record.kid,
      generation: record.generation,
      createdAt: record.createdAt,
      key,
    }
  })
  // 形状校验交给 storage-sdk：revision / currentKid / generation / 重复 kid / raw key 长度。
  return assertKeyringState<Uint8Array>({
    revision: stored.revision,
    currentKid: stored.currentKid,
    nextGeneration: stored.nextGeneration,
    keys,
  })
}

function assertRawAesKey(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== AES_GCM_WIRE.KEY_LENGTH) {
    throw new StorageError('missing-key', { operation: 'record-seal', reason: 'raw-key-required' })
  }
  return value
}

interface StorageVaultState {
  vault?: StorageVault
}

function isStorageVaultSlot(value: unknown): value is StorageVaultState {
  return typeof value === 'object' && value !== null
}

/**
 * 构造小程序 vault：storage-sdk keyring + 记录 v2 + AAD + 双读。
 * 保留旧 `createStorageVault(host)` 调用形状；`encrypt/decrypt` 改为带 recordKey（AAD 绑定需要）。
 */
export function createStorageVault(host: VaultHost): StorageVault {
  let keyring: Keyring<Uint8Array> | null = null
  let keyringLoadAttempted = false
  let legacyKey: Uint8Array | null = null
  let legacyKeyLoaded = false
  let legacyKeyCorrupt = false
  let preparePromise: Promise<boolean> | null = null

  // 同步随机数池（wx.getRandomValues 异步预取）：IV 12B 与 kid 8B 都从池里取；耗尽 fail-closed。
  const randomSource: SyncRandomSource = createSyncRandomSource(
    { getRandomValues: (length) => host.randomBytes(length) },
    { poolSize: 4096, lowWater: 256 },
  )

  function randomBytesSync(length: number): Uint8Array {
    const bytes = new Uint8Array(length)
    randomSource.fillRandom(bytes)
    return bytes
  }

  function loadLegacyKey(): Uint8Array | null {
    if (legacyKeyLoaded) return legacyKey
    legacyKeyLoaded = true

    let stored: string | null
    try {
      stored = host.readKeyHex()
    } catch {
      // 旧 key 文件读失败 ≠ 没有旧 key：标记 corrupt 让 prepare fail-closed，
      // 不能借机生成新 keyring 把旧 v1 数据留在不可读状态。
      legacyKeyCorrupt = true
      return null
    }
    if (stored === null) return null
    const normalized = stored.trim().toLowerCase()
    if (!KEY_HEX_RE.test(normalized)) {
      legacyKeyCorrupt = true
      return null
    }
    const parsed = hexToBytes(normalized)
    if (parsed === null || parsed.length !== AES_GCM_WIRE.KEY_LENGTH) {
      legacyKeyCorrupt = true
      return null
    }
    legacyKey = parsed
    return legacyKey
  }

  function loadKeyringState(): KeyringState<Uint8Array> | null {
    let raw: string | null
    try {
      raw = host.readKeyring()
    } catch (error) {
      // host 已把“文件存在但为空”标成 typed corrupt；保留该 code/reason（不降级成
      // unavailable），供测试与上层区分“损坏 fail-closed”和“存储不可用”。
      if (error instanceof StorageError) throw error
      throw new StorageError('unavailable', {
        operation: 'keyring-load',
        reason: 'keyring-read-failed',
      })
    }
    if (raw === null) return null
    return deserializeKeyring(raw)
  }

  const keyringOptions: KeyringOptions<Uint8Array> = {
    port: {
      load: async () => loadKeyringState(),
      createIfAbsent: async (candidate) => {
        const existing = loadKeyringState()
        if (existing !== null) return existing
        const json = serializeKeyring(candidate)
        if (!host.writeKeyring(json)) {
          throw new StorageError('write-failed', {
            operation: 'keyring-load',
            reason: 'keyring-write-failed',
          })
        }
        let readback: string | null
        try {
          readback = host.readKeyring()
        } catch {
          readback = null
        }
        if (readback !== json) {
          throw new StorageError('write-failed', {
            operation: 'keyring-load',
            reason: 'keyring-readback-failed',
          })
        }
        return deserializeKeyring(readback)
      },
      replace: async (expectedRevision, next) => {
        const existing = loadKeyringState()
        if (existing === null || existing.revision !== expectedRevision) return false
        const json = serializeKeyring(next)
        if (!host.writeKeyring(json)) {
          throw new StorageError('write-failed', {
            operation: 'keyring-rotate',
            reason: 'keyring-write-failed',
          })
        }
        let readback: string | null
        try {
          readback = host.readKeyring()
        } catch {
          readback = null
        }
        if (readback !== json) {
          throw new StorageError('write-failed', {
            operation: 'keyring-rotate',
            reason: 'keyring-readback-failed',
          })
        }
        return true
      },
    } satisfies KeyringPort<Uint8Array>,
    generateKey: async () => {
      const generated = await host.randomBytes(AES_GCM_WIRE.KEY_LENGTH)
      if (generated === null || generated.length < AES_GCM_WIRE.KEY_LENGTH) {
        throw new StorageError('missing-key', {
          operation: 'keyring-load',
          reason: 'random-unavailable',
        })
      }
      return generated.slice(0, AES_GCM_WIRE.KEY_LENGTH)
    },
    randomBytes: randomBytesSync,
    now: () => Date.now(),
  }

  /** 冷启动同步恢复 keyring（不依赖 prepare）：读文件 → storage-sdk 校验 → Keyring.restore。 */
  function getKeyring(): Keyring<Uint8Array> | null {
    if (keyring !== null) return keyring
    if (keyringLoadAttempted) return null
    keyringLoadAttempted = true
    try {
      const state = loadKeyringState()
      if (state !== null) keyring = Keyring.restore<Uint8Array>(keyringOptions, state)
    } catch {
      keyring = null
    }
    return keyring
  }

  function prepare(): Promise<boolean> {
    if (preparePromise !== null) return preparePromise

    preparePromise = (async () => {
      try {
        let ring = getKeyring()
        if (ring === null) {
          const legacy = loadLegacyKey()
          if (legacyKeyCorrupt) return false

          // 生成 kid（8B）需要随机池；先预取，失败则 prepare false（不落半截状态）。
          await randomSource.ensureCapacity(64)

          if (legacy !== null) {
            // 旧安装：把旧 v1 文件 key 作为 generation 1 的根密钥迁入 keyring（不换 key，
            // 旧 v1 密文继续可读）；keyring 文件不存在才写。
            const kid = `k1-${bytesToHex(randomBytesSync(8))}`
            assertKid(kid)
            const candidate: KeyringState<Uint8Array> = {
              revision: 1,
              currentKid: kid,
              nextGeneration: 2,
              keys: [{ kid, generation: 1, createdAt: Date.now(), key: legacy }],
            }
            const winner = await keyringOptions.port.createIfAbsent(candidate)
            ring = Keyring.restore<Uint8Array>(keyringOptions, winner)
          } else {
            ring = await Keyring.open<Uint8Array>(keyringOptions)
          }
          keyring = ring
        }
        // 预热随机池：后续同步 encrypt 从池里取 12B IV（不阻塞同步写）。
        await randomSource.ensureCapacity(64)
        return keyring !== null
      } catch {
        return false
      }
    })().then((ok) => {
      if (!ok) preparePromise = null
      return ok
    })

    return preparePromise
  }

  function encrypt(recordKey: string, plaintext: string): string | null {
    const ring = getKeyring()
    if (ring === null) return null
    if (utf8Bytes(plaintext).length > MAX_PLAINTEXT_BYTES) return null

    try {
      assertRecordKey(recordKey, 'record-seal')
      const key = assertRawAesKey(ring.currentKey())
      const kid = ring.currentKid
      const iv = randomBytesSync(AES_GCM_WIRE.IV_LENGTH)
      const aad = buildRecordAad({
        namespace: STORAGE_NAMESPACE,
        recordKey,
        kid,
        version: STORAGE_RECORD_VERSION,
        alg: STORAGE_RECORD_ALG,
        exp: null,
      })
      const parts = aesGcmSealParts(key, plaintext, iv, aad)
      return encodeRecord({
        v: STORAGE_RECORD_VERSION,
        alg: STORAGE_RECORD_ALG,
        kid,
        ns: STORAGE_NAMESPACE,
        iv: bytesToBase64(parts.iv),
        ct: bytesToBase64(parts.ct),
        tag: bytesToBase64(parts.tag),
        exp: null,
      })
    } catch {
      return null
    }
  }

  function decrypt(recordKey: string, encoded: string): string | null {
    const ring = getKeyring()
    if (ring === null) return null
    try {
      const record = parseRecord(encoded)
      if (record.ns !== STORAGE_NAMESPACE) return null
      if (record.exp !== null && Date.now() > record.exp) return null
      const key = ring.getKey(record.kid)
      if (key === undefined) return null
      const rawKey = assertRawAesKey(key)
      const aad = buildRecordAad({
        namespace: STORAGE_NAMESPACE,
        recordKey,
        kid: record.kid,
        version: record.v,
        alg: record.alg,
        exp: record.exp,
      })
      const iv = base64ToBytes(record.iv)
      const ct = base64ToBytes(record.ct)
      const tag = base64ToBytes(record.tag)
      if (iv === null || ct === null || tag === null) return null
      return aesGcmOpenParts(rawKey, { iv, ct, tag }, aad)
    } catch {
      return null
    }
  }

  function decryptLegacy(encoded: string): string | null {
    let key = loadLegacyKey()
    if (key === null) {
      // 旧 key 文件已不在时，退回 keyring 的 generation 1（旧 key 迁入时的同一把 key）。
      const ring = getKeyring()
      if (ring !== null) {
        const first = [...ring.state.keys].sort((left, right) => left.generation - right.generation)
        const oldest = first[0]
        if (oldest !== undefined) {
          try {
            key = assertRawAesKey(oldest.key)
          } catch {
            key = null
          }
        }
      }
    }
    if (key === null) return null
    return aesGcmDecrypt(key, encoded)
  }

  async function rotate(): Promise<boolean> {
    const ring = getKeyring()
    if (ring === null) return false
    try {
      await randomSource.ensureCapacity(64)
      const result = await ring.rotate()
      if (result.rotated) keyring = ring
      return true
    } catch {
      return false
    }
  }

  return {
    prepare,
    encrypt,
    decrypt,
    decryptLegacy,
    rotate,
    currentKid: () => getKeyring()?.currentKid ?? null,
  }
}

interface CachedValue {
  raw: string
  plain: string
}

/**
 * 透明加密 Storage 装饰器（v2 + 双读 / 迁移）：新写只写 v2（失败不写明文）；v2 读失败返回
 * null 且保留旧值；旧 v1 解密后写 v2 校验（写失败保留 v1）；旧明文仅 vault 可用且迁移写 +
 * 回读校验成功时返回并落 v2，否则 fail-closed 返回 null 且保留旧值；缓存按密文原文校验。
 */
export function createEncryptedStorage(
  storage: KeyValueStorage,
  vault: StorageVault,
): EncryptedStorage {
  const cache = new Map<string, CachedValue>()

  /** 写入 v2 并回读 / 解密校验；失败时尽力恢复 previous（旧 v1 / 旧明文 / null）。 */
  function writeVerified(key: string, previous: string | null, plain: string): string | null {
    const encrypted = vault.encrypt(key, plain)
    if (encrypted === null || !isEncodedRecord(encrypted)) return null
    if (!storage.setItem(key, encrypted)) return null
    const readback = storage.getItem(key)
    if (readback !== encrypted) return null
    if (vault.decrypt(key, encrypted) !== plain) return null
    cache.set(key, { raw: encrypted, plain })
    return encrypted
  }

  function restorePrevious(key: string, previous: string | null): void {
    try {
      const current = storage.getItem(key)
      if (previous === null) {
        if (current !== null) storage.removeItem(key)
        return
      }
      if (current !== previous) storage.setItem(key, previous)
    } catch {
      // 恢复是尽力而为；原始失败已经是权威信号。
    }
  }

  function readV2(key: string, raw: string): string | null {
    const cached = cache.get(key)
    if (cached !== undefined && cached.raw === raw) return cached.plain

    const plain = vault.decrypt(key, raw)
    if (plain === null) {
      cache.delete(key)
      return null
    }
    cache.set(key, { raw, plain })
    return plain
  }

  function migrateKey(key: string, raw: string): string | null {
    // 旧明文：vault 不可用 / 写入或回读校验失败 → fail-closed（不返回明文，保留旧值）。
    const encrypted = writeVerified(key, raw, raw)
    if (encrypted === null) {
      cache.delete(key)
      restorePrevious(key, raw)
      return null
    }
    return raw
  }

  function migrateV1(key: string, raw: string): string | null {
    const plain = vault.decryptLegacy(raw.slice(ENCRYPTED_VALUE_PREFIX.length))
    if (plain === null) {
      cache.delete(key)
      return null
    }

    // 迁移为 v2（写后回读 + 解密校验）；失败保留旧 v1，本次仍返回已解出的明文（下次重试）。
    const encrypted = writeVerified(key, raw, plain)
    if (encrypted === null) {
      cache.delete(key)
      restorePrevious(key, raw)
    }
    return plain
  }

  function getItem(key: string): string | null {
    const raw = storage.getItem(key)
    if (raw === null) {
      cache.delete(key)
      return null
    }
    if (isEncodedRecord(raw)) return readV2(key, raw)
    if (raw.startsWith(ENCRYPTED_VALUE_PREFIX)) return migrateV1(key, raw)
    return migrateKey(key, raw)
  }

  function setItem(key: string, value: string): boolean {
    const previous = storage.getItem(key)
    const encrypted = writeVerified(key, previous, value)
    if (encrypted === null) {
      cache.delete(key)
      // 写入失败（配额 / 回读不一致）不能留下半截新值，也不能丢旧值。
      restorePrevious(key, previous)
      return false
    }
    return true
  }

  function removeItem(key: string): void {
    cache.delete(key)
    storage.removeItem(key)
  }

  /** 尽力迁移旧 v1 / 旧明文（读即迁移）；vault 不可用时保持旧值不动。 */
  function migrateLegacyKeys(keys: readonly string[]): {
    migrated: number
    failed: number
    missing: number
  } {
    let migrated = 0
    let failed = 0
    let missing = 0
    for (const key of keys) {
      const raw = storage.getItem(key)
      if (raw === null) {
        missing += 1
        continue
      }
      if (isEncodedRecord(raw)) {
        // 已是 v2：校验可解（损坏不吞）。
        if (vault.decrypt(key, raw) === null) failed += 1
        else migrated += 1
        continue
      }
      const plain = getItem(key)
      const after = storage.getItem(key)
      if (plain !== null && after !== null && isEncodedRecord(after)) migrated += 1
      else failed += 1
    }
    return { migrated, failed, missing }
  }

  return { getItem, setItem, removeItem, migrateLegacyKeys }
}

/** 运行期唯一 vault（挂 AppService 全局 slot，避免多 chunk 各自加载 / 生成 keyring 与随机池）。 */
export function getStorageVault(): StorageVault {
  const slot = getRuntimeStateSlot<StorageVaultState>(
    'storageVault',
    isStorageVaultSlot,
    () => ({}),
  )
  slot.vault ??= createStorageVault(createWxVaultHost())
  return slot.vault
}

/** 预热 / 生成 keyring 并预取随机池；失败不抛（vault 不可用时读写 fail-closed）。 */
export function prepareStorageVault(): Promise<boolean> {
  return getStorageVault().prepare()
}

/** 凭据存储用的加密适配层（AT / RT / signKey；deviceId 等非敏感项仍走明文 wxStorage）。 */
export const wxEncryptedStorage: EncryptedStorage = createEncryptedStorage(
  wxStorage,
  getStorageVault(),
)
