import type {
  KeyringOptions,
  KeyringPort,
  KeyringState,
  SyncRecordCipher,
} from '@walnut/storage-sdk'
import type { SyncRandomSource } from './random-pool'
import type { KeyValueStorage } from './storage'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import {
  assertKeyringState,
  assertKid,
  isEncodedRecord,
  Keyring,
  openRecordSync,
  parseRecord,
  sealRecordSync,
  StorageError,
} from '@walnut/storage-sdk'
import { getRuntimeStateSlot } from '@/runtime-state'
import { aesGcmDecrypt, aesGcmOpenParts, aesGcmSealParts } from './aes-gcm'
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
 * 不是 OS Keystore 级隔离；存储键语义（AT / RT / 设备 RSA）不变。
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
const KEYRING_ANCHOR_VERSION = 1
const KEYRING_BACKUP_SUFFIX = '.bak'
const KEYRING_ANCHOR_SUFFIX = '.anchor'

/** 当前根密钥使用超过该时长后，下次启动触发轮换（配合 rotateStorageVaultIfDue）。 */
export const VAULT_KEY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/**
 * 设备 RSA 私钥记录（PKCS#8 PEM + SPKI PEM 的 JSON）的加密存储键（设备级身份）。
 * 与 AT/RT/sessionKey 分键：登出不清、显式 reset / 损坏才重建；记录整体走 v2 AES-GCM
 * + AAD（`walnut-miniapp.credential-store` namespace）。**best-effort**：keyring 与密文同在
 * 小程序沙箱，只防存储快照，不是 OS Keystore 级隔离（M1，不夸大）。
 */
export const DEVICE_RSA_STORAGE_KEY = 'WALNUT_MINI_DEVICE_RSA_KEY'

/**
 * 会话 P-256 私钥封存槽（Sign v3，每 sid 一条；与设备 RSA / AT / RT 分键）。
 * 记录整体（含封存的私钥 JWK）经本文件 AES-256-GCM + AAD 加密；**不是** OS Keystore，
 * keyring 与密文同在小程序沙箱（best-effort，只防 storage 快照）。
 */
export const SESSION_KEY_STORAGE_KEY = 'WALNUT_MINI_SESSION_KEY_STORE'

/**
 * 凭据存储中会被加密的键（`api/auth-token.ts` 的 ACCESS / REFRESH、设备 RSA 记录、
 * 会话 P-256 封存槽）。
 * 轮换重加密只碰这些键，不枚举 / 改写其它 storage 条目。
 */
export const MINIAPP_CREDENTIAL_STORAGE_KEYS = [
  WalnutAdminConstAppTokenKey.ACCESS,
  WalnutAdminConstAppTokenKey.REFRESH,
  DEVICE_RSA_STORAGE_KEY,
  SESSION_KEY_STORAGE_KEY,
] as const

export interface KeyringRecoveryRecord {
  recoveredAt: number
  source: 'backup'
  revision: number
  generation: number
  /** 主文件当时的问题（不含任何 key 材料）。 */
  mainProblem: 'missing' | 'corrupt' | 'rolled-back'
  /** 当时的单调锚点 revision；null = 尚无锚点（旧装首次升级）。 */
  anchorRevision: number | null
}

export interface ReencryptStorageResult {
  reencrypted: number
  alreadyCurrent: number
  failed: number
  missing: number
}

export interface RotateStorageResult {
  rotated: boolean
  reencrypted: number
  alreadyCurrent: number
  failed: number
  missing: number
  retired: number
  retireFailed: number
}

export interface VaultHost {
  readKeyHex: () => string | null
  writeKeyHex: (hex: string) => boolean
  /** 新 keyring 状态文件（stdlib JSON）；缺失返回 null，读失败可抛（vault 会 fail-closed）。 */
  readKeyring: () => string | null
  /** 写 keyring 状态文件；实现方必须做回读校验，返回是否确实落盘。 */
  writeKeyring: (json: string) => boolean
  /** 最近一次成功提交的 keyring 备份（`.bak`）；缺失返回 null，读错误可抛。 */
  readKeyringBackup?: () => string | null
  /** 单调防回滚锚点（`.anchor`，仅 revision / generation / kid，不含 key）；缺失 null。 */
  readKeyringAnchor?: () => string | null
  /** 写回滚锚点；返回是否写入并回读成功。 */
  writeKeyringAnchor?: (json: string) => boolean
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
  /** 退役除当前 generation 外的全部旧 key（调用方须先确认重加密成功）。 */
  retireOldKeys: () => Promise<{ retired: number; failed: number }>
  /** 当前根密钥的 kid / generation / createdAt（用于周期轮换策略；未就绪 null）。 */
  rotationInfo: () => { kid: string; generation: number; createdAt: number } | null
  /** 零化内存 raw key、丢弃 keyring / 旧 key 引用；下次 prepare / 同步读会从文件重新加载。 */
  closeMemory: () => void
  /** 最近一次从 `.bak` 自动恢复的信息（无则 null）。 */
  lastRecovery: () => KeyringRecoveryRecord | null
}

export interface EncryptedStorage extends KeyValueStorage {
  /** 尽力批量迁移旧明文 / v1 值（读取即迁移）；返回各状态计数。 */
  migrateLegacyKeys: (keys: readonly string[]) => {
    migrated: number
    failed: number
    missing: number
  }
  /**
   * 把 keys 中仍是旧 kid 的 v2 记录（以及尚未迁移的 v1 / 明文）用当前 kid 重加密；
   * 每条均写后回读 + 解密校验，失败保留旧值并计数，可安全重跑。
   */
  reencryptAll: (keys: readonly string[]) => ReencryptStorageResult
  /** 轮换 + 重加密；只有全部目标成功才退役旧 generation（否则保留旧 key 供双读/重试）。 */
  rotateKeys: (keys: readonly string[]) => Promise<RotateStorageResult>
  /** 清空明文缓存（内存密钥由 `vault.closeMemory()` 零化）。 */
  clearMemory: () => void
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

function keyringBackupPath(): string | null {
  const path = keyringPath()
  return path === null ? null : `${path}${KEYRING_BACKUP_SUFFIX}`
}

function keyringAnchorPath(): string | null {
  const path = keyringPath()
  return path === null ? null : `${path}${KEYRING_ANCHOR_SUFFIX}`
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

    readKeyringBackup() {
      const path = keyringBackupPath()
      if (path === null) return null
      try {
        const value: unknown = wx.getFileSystemManager().readFileSync(path, 'utf8')
        return typeof value === 'string' ? value : null
      } catch (error) {
        if (isMissingFileError(error)) return null
        throw new Error('vault keyring backup read failed')
      }
    },

    readKeyringAnchor() {
      const path = keyringAnchorPath()
      if (path === null) return null
      try {
        const value: unknown = wx.getFileSystemManager().readFileSync(path, 'utf8')
        return typeof value === 'string' ? value : null
      } catch (error) {
        if (isMissingFileError(error)) return null
        throw new Error('vault keyring anchor read failed')
      }
    },

    writeKeyringAnchor(json) {
      const path = keyringAnchorPath()
      if (path === null) return false
      const tmpPath = `${path}.tmp`
      try {
        const fs = wx.getFileSystemManager()
        fs.writeFileSync(tmpPath, json, 'utf8')
        if (fs.readFileSync(tmpPath, 'utf8') !== json) return false
        let replaced = false
        if (typeof fs.renameSync === 'function') {
          try {
            fs.renameSync(tmpPath, path)
            replaced = true
          } catch {
            replaced = false
          }
        }
        if (!replaced) fs.writeFileSync(path, json, 'utf8')
        if (fs.readFileSync(path, 'utf8') !== json) return false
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

    writeKeyring(json) {
      const path = keyringPath()
      if (path === null) return false
      const tmpPath = `${path}.tmp`
      const backupPath = `${path}${KEYRING_BACKUP_SUFFIX}`
      try {
        const fs = wx.getFileSystemManager()
        // 1) 先写临时文件并回读校验；此时主文件与 .bak（上一份已提交状态）都未动。
        fs.writeFileSync(tmpPath, json, 'utf8')
        if (fs.readFileSync(tmpPath, 'utf8') !== json) {
          try {
            fs.unlinkSync(tmpPath)
          } catch {
            // 清理失败不影响 fail-closed 返回值。
          }
          return false
        }

        // 2) 原子替换主文件（renameSync 可用时）；旧平台不支持覆盖式 rename 时退回直接写，
        //    仍有 temp 回读与 .bak 兜底。
        let replaced = false
        if (typeof fs.renameSync === 'function') {
          try {
            fs.renameSync(tmpPath, path)
            replaced = true
          } catch {
            replaced = false
          }
        }
        if (!replaced) fs.writeFileSync(path, json, 'utf8')

        // 3) 主文件最终回读确认（同时覆盖 rename/fallback 两种路径）。
        if (fs.readFileSync(path, 'utf8') !== json) return false

        // 4) 主文件成功后才把 .bak 提升为「最新已提交 keyring」（last-known-good）：
        //    主写失败/崩溃时 .bak 仍是上一份成功状态；恢复时用 .bak 回写主文件。
        //    备份写失败不改变主写入结果（best-effort），但会失去下一次自动恢复能力。
        try {
          fs.writeFileSync(backupPath, json, 'utf8')
          if (fs.readFileSync(backupPath, 'utf8') !== json) {
            try {
              fs.unlinkSync(backupPath)
            } catch {
              // 坏备份删除失败也保留原样；加载时校验失败不会被采用。
            }
          }
        } catch {
          // 备份失败（配额/权限）不阻断主写入；主文件已回读确认。
        }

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

interface KeyringAnchorState {
  revision: number
  nextGeneration: number
  currentKid: string
}

function serializeKeyringAnchor(state: KeyringState<Uint8Array>): string {
  const anchor: KeyringAnchorState & { v: typeof KEYRING_ANCHOR_VERSION } = {
    v: KEYRING_ANCHOR_VERSION,
    revision: state.revision,
    nextGeneration: state.nextGeneration,
    currentKid: state.currentKid,
  }
  return JSON.stringify(anchor)
}

/** 锚点只存 revision / nextGeneration / currentKid（不含任何 key 材料）；畸形 fail-closed。 */
function deserializeKeyringAnchor(raw: string): KeyringAnchorState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: 'keyring-anchor-malformed',
    })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: 'keyring-anchor-malformed',
    })
  }
  const anchor = parsed as Partial<KeyringAnchorState & { v: unknown }>
  if (anchor.v !== KEYRING_ANCHOR_VERSION) {
    throw new StorageError('version', {
      operation: 'keyring-load',
      reason: 'keyring-anchor-unsupported-version',
    })
  }
  if (
    typeof anchor.revision !== 'number' ||
    !Number.isSafeInteger(anchor.revision) ||
    anchor.revision < 1 ||
    typeof anchor.nextGeneration !== 'number' ||
    !Number.isSafeInteger(anchor.nextGeneration) ||
    anchor.nextGeneration < 2 ||
    typeof anchor.currentKid !== 'string'
  ) {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: 'keyring-anchor-malformed',
    })
  }
  try {
    assertKid(anchor.currentKid)
  } catch {
    throw new StorageError('corrupt', {
      operation: 'keyring-load',
      reason: 'keyring-anchor-malformed',
    })
  }
  return {
    revision: anchor.revision,
    nextGeneration: anchor.nextGeneration,
    currentKid: anchor.currentKid,
  }
}

/** state 比锚点旧 / 同 revision 但 kid 或 generation 不一致 = 回滚或篡改。 */
function isKeyringBehindAnchor(
  state: KeyringState<Uint8Array>,
  anchor: KeyringAnchorState,
): boolean {
  if (state.revision < anchor.revision) return true
  if (state.revision === anchor.revision) {
    return state.nextGeneration !== anchor.nextGeneration || state.currentKid !== anchor.currentKid
  }
  return false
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
  let lastRecoveryRecord: KeyringRecoveryRecord | null = null
  /** closeMemory 之后进入 fail-closed：同步读写不可用，直到下次 prepare 重新加载 keyring。 */
  let memoryClosed = false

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

  /** 把小程序纯 JS AES-GCM 注入 storage-sdk 的同步记录层（格式/AAD/校验单一真源）。 */
  const syncCipher: SyncRecordCipher = {
    seal({ key, plaintext, iv, aad }) {
      const parts = aesGcmSealParts(key, plaintext, iv, aad)
      return { ct: parts.ct, tag: parts.tag }
    },
    open({ key, iv, ct, tag, aad }) {
      return aesGcmOpenParts(key, { iv, ct, tag }, aad)
    },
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

  function readAnchor(): KeyringAnchorState | null {
    if (host.readKeyringAnchor === undefined) return null
    let raw: string | null
    try {
      raw = host.readKeyringAnchor()
    } catch {
      throw new StorageError('unavailable', {
        operation: 'keyring-load',
        reason: 'keyring-anchor-read-failed',
      })
    }
    if (raw === null) return null
    if (raw.trim().length === 0) {
      throw new StorageError('corrupt', {
        operation: 'keyring-load',
        reason: 'keyring-anchor-empty',
      })
    }
    return deserializeKeyringAnchor(raw)
  }

  /** 状态比锚点新时推进锚点（best-effort；失败不阻断已成功的读/写）。 */
  function syncAnchor(state: KeyringState<Uint8Array>): void {
    if (host.writeKeyringAnchor === undefined) return
    try {
      const anchor = readAnchor()
      if (anchor !== null) {
        if (isKeyringBehindAnchor(state, anchor)) return
        if (
          anchor.revision === state.revision &&
          anchor.nextGeneration === state.nextGeneration &&
          anchor.currentKid === state.currentKid
        ) {
          return
        }
      }
      host.writeKeyringAnchor(serializeKeyringAnchor(state))
    } catch {
      // 锚点读/写失败不阻断主流程；下次加载由 readAnchor 的 fail-closed 语义接管。
    }
  }

  function noteRecovery(
    state: KeyringState<Uint8Array>,
    mainProblem: KeyringRecoveryRecord['mainProblem'],
    anchorRevision: number | null,
  ): void {
    const generation = state.keys.reduce((max, entry) => Math.max(max, entry.generation), 0)
    lastRecoveryRecord = {
      recoveredAt: Date.now(),
      source: 'backup',
      revision: state.revision,
      generation,
      mainProblem,
      anchorRevision,
    }
    try {
      console.warn('[storage] keyring restored from backup', {
        revision: state.revision,
        generation,
        mainProblem,
        anchorRevision,
      })
    } catch {
      // 日志不可用时仍返回已恢复状态。
    }
  }

  function recoverFromBackup(
    mainProblem: KeyringRecoveryRecord['mainProblem'],
    anchor: KeyringAnchorState | null,
    fallbackError: StorageError,
  ): KeyringState<Uint8Array> {
    let backupRaw: string | null = null
    let backupReadFailed = false
    if (host.readKeyringBackup !== undefined) {
      try {
        backupRaw = host.readKeyringBackup()
      } catch {
        backupReadFailed = true
      }
    }
    if (backupRaw === null || backupReadFailed) {
      // 无备份 / 备份读失败：保持 fail-closed，绝不静默生成新 keyring。
      throw fallbackError
    }
    let backupState: KeyringState<Uint8Array>
    try {
      backupState = deserializeKeyring(backupRaw)
    } catch {
      throw new StorageError('corrupt', {
        operation: 'keyring-load',
        reason: 'keyring-backup-corrupt',
      })
    }
    if (anchor !== null && isKeyringBehindAnchor(backupState, anchor)) {
      // 备份比单调锚点旧 / 同 revision 不同 kid：不自动恢复过期或被回滚的备份。
      throw new StorageError('corrupt', {
        operation: 'keyring-load',
        reason: 'keyring-backup-stale',
      })
    }
    // 回写主文件：writeKeyring 同时把 .bak 更新为同一份；失败则保留原文件 fail-closed。
    let written = false
    try {
      written = host.writeKeyring(backupRaw)
    } catch {
      written = false
    }
    if (!written) {
      throw new StorageError('unavailable', {
        operation: 'keyring-load',
        reason: 'keyring-recovery-write-failed',
      })
    }
    let readback: string | null = null
    try {
      readback = host.readKeyring()
    } catch {
      readback = null
    }
    if (readback !== backupRaw) {
      throw new StorageError('unavailable', {
        operation: 'keyring-load',
        reason: 'keyring-recovery-readback-failed',
      })
    }
    syncAnchor(backupState)
    noteRecovery(backupState, mainProblem, anchor?.revision ?? null)
    return backupState
  }

  function loadKeyringState(): KeyringState<Uint8Array> | null {
    const anchor = readAnchor()

    let mainRaw: string | null = null
    let mainProblem: 'missing' | 'corrupt' | null = null
    try {
      mainRaw = host.readKeyring()
    } catch (error) {
      // host 已把“文件存在但为空”标成 typed corrupt；保留该 code/reason（不降级成
      // unavailable），供测试与上层区分“损坏 fail-closed”和“存储不可用”。
      if (error instanceof StorageError) {
        mainProblem = 'corrupt'
      } else {
        // 普通 I/O / 权限错误不触发备份恢复：避免瞬时读失败把旧备份覆盖到更新的主文件。
        throw new StorageError('unavailable', {
          operation: 'keyring-load',
          reason: 'keyring-read-failed',
        })
      }
    }

    if (mainRaw !== null) {
      let mainState: KeyringState<Uint8Array> | null = null
      try {
        mainState = deserializeKeyring(mainRaw)
      } catch {
        mainProblem = 'corrupt'
      }
      if (mainState !== null) {
        if (anchor !== null && isKeyringBehindAnchor(mainState, anchor)) {
          // 主文件可读但比锚点旧：回滚。仅当 `.bak` 仍是锚点对应的最新已提交状态时恢复；
          // 否则 fail-closed（不静默回退到过期备份）。
          return recoverFromBackup(
            'rolled-back',
            anchor,
            new StorageError('corrupt', {
              operation: 'keyring-load',
              reason: 'keyring-rollback',
            }),
          )
        }
        syncAnchor(mainState)
        return mainState
      }
    } else if (mainProblem === null) {
      mainProblem = 'missing'
    }

    // 主文件缺失或损坏：尝试 `.bak`（最后一份成功提交的 keyring）。
    if (mainProblem === 'missing' && anchor === null) {
      // 无主文件、无锚点：可能是首次安装，也可能是旧装只剩备份。有备份则恢复，否则首装。
      if (host.readKeyringBackup === undefined) return null
      let backupRaw: string | null = null
      try {
        backupRaw = host.readKeyringBackup()
      } catch {
        throw new StorageError('unavailable', {
          operation: 'keyring-load',
          reason: 'keyring-backup-read-failed',
        })
      }
      if (backupRaw === null) return null
      return recoverFromBackup(
        'missing',
        null,
        new StorageError('corrupt', { operation: 'keyring-load', reason: 'keyring-missing' }),
      )
    }

    return recoverFromBackup(
      mainProblem ?? 'corrupt',
      anchor,
      new StorageError('corrupt', {
        operation: 'keyring-load',
        reason: mainProblem === 'missing' ? 'keyring-missing-with-anchor' : 'keyring-main-corrupt',
      }),
    )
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
        const state = deserializeKeyring(readback)
        syncAnchor(state)
        return state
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
        syncAnchor(next)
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
    if (memoryClosed) return null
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
        memoryClosed = false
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
    try {
      const kid = ring.currentKid
      const key = assertRawAesKey(ring.currentKey())
      const iv = randomBytesSync(AES_GCM_WIRE.IV_LENGTH)
      return sealRecordSync({
        cipher: syncCipher,
        key,
        kid,
        namespace: STORAGE_NAMESPACE,
        recordKey,
        plaintext,
        iv,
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
      return openRecordSync({
        cipher: syncCipher,
        encoded,
        namespace: STORAGE_NAMESPACE,
        recordKey,
        key: rawKey,
      })
    } catch {
      return null
    }
  }

  function decryptLegacy(encoded: string): string | null {
    if (memoryClosed) return null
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

  async function retireOldKeys(): Promise<{ retired: number; failed: number }> {
    const ring = getKeyring()
    if (ring === null) return { retired: 0, failed: 0 }
    const currentKid = ring.currentKid
    const targets = ring.state.keys
      .filter((entry) => entry.kid !== currentKid)
      .map((entry) => entry.kid)
    let retired = 0
    let failed = 0
    for (const kid of targets) {
      try {
        await ring.retire(kid)
        retired += 1
      } catch {
        failed += 1
      }
    }
    return { retired, failed }
  }

  function rotationInfo(): { kid: string; generation: number; createdAt: number } | null {
    const ring = getKeyring()
    if (ring === null) return null
    const current = ring.state.keys.find((entry) => entry.kid === ring.currentKid)
    if (current === undefined) return null
    return { kid: current.kid, generation: current.generation, createdAt: current.createdAt }
  }

  function closeMemory(): void {
    const ring = keyring
    keyring = null
    keyringLoadAttempted = false
    preparePromise = null
    try {
      ring?.clearMemory()
    } catch {
      // best-effort zeroization
    }
    if (legacyKey !== null) legacyKey.fill(0)
    legacyKey = null
    legacyKeyLoaded = false
    legacyKeyCorrupt = false
    memoryClosed = true
  }

  return {
    prepare,
    encrypt,
    decrypt,
    decryptLegacy,
    rotate,
    currentKid: () => getKeyring()?.currentKid ?? null,
    retireOldKeys,
    rotationInfo,
    closeMemory,
    lastRecovery: () => lastRecoveryRecord,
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

  /**
   * 把 `keys` 中旧 kid 的 v2 记录（以及未迁移的 v1 / 旧明文）用当前 kid 重加密。
   * 每条写后回读 + 解密校验，失败保留原值并计数；幂等，可安全重跑（崩溃后继续）。
   */
  function reencryptAll(keys: readonly string[]): ReencryptStorageResult {
    const summary: ReencryptStorageResult = {
      reencrypted: 0,
      alreadyCurrent: 0,
      failed: 0,
      missing: 0,
    }
    const currentKid = vault.currentKid()
    if (currentKid === null) {
      summary.failed = keys.length
      return summary
    }

    for (const key of keys) {
      const raw = storage.getItem(key)
      if (raw === null) {
        summary.missing += 1
        continue
      }
      if (isEncodedRecord(raw)) {
        let record
        try {
          record = parseRecord(raw)
        } catch {
          summary.failed += 1
          continue
        }
        if (record.ns !== STORAGE_NAMESPACE) {
          summary.failed += 1
          continue
        }
        const plain = vault.decrypt(key, raw)
        if (plain === null) {
          summary.failed += 1
          continue
        }
        if (record.kid === currentKid) {
          summary.alreadyCurrent += 1
          continue
        }
        const written = writeVerified(key, raw, plain)
        if (written === null) {
          cache.delete(key)
          restorePrevious(key, raw)
          summary.failed += 1
          continue
        }
        summary.reencrypted += 1
        continue
      }

      // 旧 v1 / 旧明文：getItem 读取即迁移（写后回读校验）；成功即新 kid 的 v2。
      const plain = getItem(key)
      const after = storage.getItem(key)
      if (plain !== null && after !== null && isEncodedRecord(after)) {
        try {
          const record = parseRecord(after)
          if (record.ns === STORAGE_NAMESPACE && record.kid === currentKid) {
            summary.reencrypted += 1
            continue
          }
        } catch {
          // fallthrough → failed
        }
      }
      summary.failed += 1
    }
    return summary
  }

  /**
   * 轮换 + 重加密 + 退役：只有全部目标键都成功（或缺失）才退役旧 generation；
   * 任一失败则保留旧 key（旧记录继续可双读），下次可重试。旧记录在新 key 下不可读之前
   * 不得退役——这是失败恢复的核心不变量。
   */
  async function rotateKeys(keys: readonly string[]): Promise<RotateStorageResult> {
    const result: RotateStorageResult = {
      rotated: false,
      reencrypted: 0,
      alreadyCurrent: 0,
      failed: 0,
      missing: 0,
      retired: 0,
      retireFailed: 0,
    }
    if (vault.currentKid() === null) {
      result.failed = keys.length
      return result
    }
    const rotated = await vault.rotate()
    result.rotated = rotated
    if (!rotated) {
      result.failed = keys.length
      return result
    }
    const summary = reencryptAll(keys)
    result.reencrypted = summary.reencrypted
    result.alreadyCurrent = summary.alreadyCurrent
    result.failed = summary.failed
    result.missing = summary.missing
    if (summary.failed === 0) {
      const retired = await vault.retireOldKeys()
      result.retired = retired.retired
      result.retireFailed = retired.failed
    }
    return result
  }

  /** 清空明文缓存（登出 / 进入后台时与 vault.closeMemory 一起调用）。 */
  function clearMemory(): void {
    cache.clear()
  }

  return { getItem, setItem, removeItem, migrateLegacyKeys, reencryptAll, rotateKeys, clearMemory }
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

/** 凭据存储用的加密适配层（AT / RT / 设备 RSA；deviceId 等非敏感项仍走明文 wxStorage）。 */
export const wxEncryptedStorage: EncryptedStorage = createEncryptedStorage(
  wxStorage,
  getStorageVault(),
)

/** 根密钥是否已到轮换周期（当前 generation 的 createdAt 超过 maxAgeMs；未就绪 false）。 */
export function isStorageKeyRotationDue(
  vault: StorageVault,
  options: { now?: number; maxAgeMs?: number } = {},
): boolean {
  const info = vault.rotationInfo()
  if (info === null) return false
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? VAULT_KEY_MAX_AGE_MS
  return now - info.createdAt >= maxAgeMs
}

export interface RotateStorageVaultOptions {
  now?: number
  maxAgeMs?: number
  keys?: readonly string[]
  /** 测试注入；缺省用运行期单例 vault / wxEncryptedStorage。 */
  vault?: StorageVault
  encrypted?: EncryptedStorage
}

/**
 * 生产轮换入口（启动 / onShow 时调用）：仅在当前根密钥超过 `maxAgeMs`（默认 30 天）时
 * 执行 rotateKeys。返回 null 表示未到期 / vault 未就绪；失败时保留旧 key，可安全重试。
 */
export async function rotateStorageVaultIfDue(
  options: RotateStorageVaultOptions = {},
): Promise<RotateStorageResult | null> {
  const vault = options.vault ?? getStorageVault()
  const encrypted = options.encrypted ?? wxEncryptedStorage
  if (!(await vault.prepare())) return null
  if (!isStorageKeyRotationDue(vault, options)) return null
  return encrypted.rotateKeys(options.keys ?? MINIAPP_CREDENTIAL_STORAGE_KEYS)
}

/**
 * 登出 / 进入后台（onHide）时调用：清明文缓存 + 零化 keyring 内存 raw key。
 * 磁盘 keyring 文件保持不变；下次 prepare / 同步读会从主文件（或 .bak 自动恢复）重新加载。
 * JS 字符串/已复制缓冲区无法保证清零——只能做到 raw key 就地 fill(0) + 丢引用（best-effort）。
 */
export function closeStorageVaultMemory(): void {
  wxEncryptedStorage.clearMemory()
  const slot = getRuntimeStateSlot<StorageVaultState>(
    'storageVault',
    isStorageVaultSlot,
    () => ({}),
  )
  slot.vault?.closeMemory()
}
