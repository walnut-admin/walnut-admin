import type { KeyValueStorage } from './storage'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { getRuntimeStateSlot } from '@/runtime-state'
import { aesGcmDecrypt, aesGcmEncrypt } from './aes-gcm'
import { hmacSha256Hex } from './hmac-sha256'
import { wxStorage } from './storage'

/**
 * 小程序凭据存储加密层（AU-12 / W-23），仿照前端「独立密钥库 + AES-GCM 透明装饰器」。
 *
 * 密钥边界：随机 32 字节主密钥落在小程序文件系统（USER_DATA_PATH 独立文件，对应前端
 * IndexedDB vault），密文落在 wx storage（对应 localStorage）；读写仍同步。密钥生成 /
 * 每进程 IV salt 用 `wx.getRandomValues`（异步 CSPRNG；不用 `crypto` polyfill 的
 * Math.random fallback）；IV 由 HMAC(key, domain|salt|counter) 派生，salt 每次启动随机。
 * 残余风险：文件与 storage 同属小程序沙箱，root / 运行时 hook / 脚本注入仍可同时拿到
 * 密钥与密文——这是防「只拿到 storage 快照」的纵深防御，不是 OS Keystore 级隔离。
 */

export const ENCRYPTED_VALUE_PREFIX = 'WALNUT_MINI_ENC_V1:'
export const VAULT_KEY_FILE_NAME = 'walnut-mini-vault.key'
const KEY_HEX_RE = /^[0-9a-f]{64}$/
const IV_DOMAIN = 'walnut-mini-storage-v1'
const IV_SALT_LENGTH = 32

export interface VaultHost {
  readKeyHex: () => string | null
  writeKeyHex: (hex: string) => boolean
  randomBytes: (length: number) => Promise<Uint8Array | null>
}

export interface StorageVault {
  prepare: () => Promise<boolean>
  encrypt: (plaintext: string) => string | null
  decrypt: (encoded: string) => string | null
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

function resolveKeyFilePath(): string | null {
  try {
    const base = wx.env?.USER_DATA_PATH
    if (typeof base !== 'string' || base.length === 0) return null
    return `${base}/${VAULT_KEY_FILE_NAME}`
  } catch {
    return null
  }
}

/** wx 运行期 host：密钥文件走 FileSystemManager 同步 API，随机数走 wx.getRandomValues。 */
export function createWxVaultHost(): VaultHost {
  return {
    readKeyHex() {
      const path = resolveKeyFilePath()
      if (path === null) return null
      try {
        const fs = wx.getFileSystemManager()
        const value: unknown = fs.readFileSync(path, 'utf8')
        return typeof value === 'string' && value.length > 0 ? value.trim().toLowerCase() : null
      } catch {
        return null
      }
    },

    writeKeyHex(hex) {
      const path = resolveKeyFilePath()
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

export function createStorageVault(host: VaultHost): StorageVault {
  let key: Uint8Array | null = null
  let keyLoaded = false
  let ivSalt: Uint8Array | null = null
  let ivCounter = 0
  let preparePromise: Promise<boolean> | null = null

  function loadKey(): Uint8Array | null {
    if (keyLoaded) return key
    keyLoaded = true

    const stored = host.readKeyHex()
    if (stored === null) return null
    const normalized = stored.trim().toLowerCase()
    if (!KEY_HEX_RE.test(normalized)) return null
    const parsed = hexToBytes(normalized)
    if (parsed === null || parsed.length !== AES_GCM_WIRE.KEY_LENGTH) return null
    key = parsed
    return key
  }

  function prepare(): Promise<boolean> {
    if (preparePromise !== null) return preparePromise

    preparePromise = (async () => {
      try {
        if (loadKey() === null) {
          const generated = await host.randomBytes(AES_GCM_WIRE.KEY_LENGTH)
          if (generated === null || generated.length < AES_GCM_WIRE.KEY_LENGTH) return false
          const candidate = generated.slice(0, AES_GCM_WIRE.KEY_LENGTH)
          const hex = bytesToHex(candidate)
          if (!host.writeKeyHex(hex)) return false
          const stored = host.readKeyHex()
          if (stored === null || stored.trim().toLowerCase() !== hex) return false
          key = candidate
          keyLoaded = true
        }

        if (ivSalt === null) {
          const salt = await host.randomBytes(IV_SALT_LENGTH)
          if (salt === null || salt.length < IV_SALT_LENGTH) return false
          ivSalt = salt.slice(0, IV_SALT_LENGTH)
          ivCounter = 0
        }
        return true
      } catch {
        return false
      }
    })().then((ok) => {
      if (!ok) preparePromise = null
      return ok
    })

    return preparePromise
  }

  function encrypt(plaintext: string): string | null {
    const currentKey = loadKey()
    if (currentKey === null || ivSalt === null) return null
    if (!Number.isSafeInteger(ivCounter) || ivCounter >= Number.MAX_SAFE_INTEGER) return null

    ivCounter += 1
    const digest = hmacSha256Hex(
      `${IV_DOMAIN}|${bytesToHex(ivSalt)}|${ivCounter.toString(16)}`,
      currentKey,
    )
    const iv = hexToBytes(digest.slice(0, AES_GCM_WIRE.IV_LENGTH * 2))
    if (iv === null) return null

    try {
      return aesGcmEncrypt(currentKey, plaintext, iv)
    } catch {
      return null
    }
  }

  function decrypt(encoded: string): string | null {
    const currentKey = loadKey()
    if (currentKey === null) return null
    return aesGcmDecrypt(currentKey, encoded)
  }

  return { prepare, encrypt, decrypt }
}

interface CachedValue {
  raw: string
  plain: string
}

/**
 * 透明加密 Storage 装饰器（对应 `@walnut/client/persistent/enhance`）：
 * · 新值写为 `prefix + base64(iv|ct|tag)`；加密不可用时返回 false，绝不回退写明文；
 * · 解密/认证失败视为无值并删除脏条目；兼容旧版本 / e2e 明文并在可加密时迁移；
 * · 按密文原文缓存解密结果：每次仍读底层 storage，外部清 cache 仍立即未登录。
 */
export function createEncryptedStorage(
  storage: KeyValueStorage,
  vault: StorageVault,
): KeyValueStorage {
  const cache = new Map<string, CachedValue>()

  function migrateLegacy(key: string, raw: string): void {
    const encrypted = vault.encrypt(raw)
    if (encrypted === null) return
    const nextRaw = `${ENCRYPTED_VALUE_PREFIX}${encrypted}`
    if (storage.setItem(key, nextRaw)) cache.set(key, { raw: nextRaw, plain: raw })
  }

  return {
    getItem(key) {
      const raw = storage.getItem(key)
      if (raw === null) {
        cache.delete(key)
        return null
      }

      if (!raw.startsWith(ENCRYPTED_VALUE_PREFIX)) {
        migrateLegacy(key, raw)
        return raw
      }

      const cached = cache.get(key)
      if (cached !== undefined && cached.raw === raw) return cached.plain

      const plain = vault.decrypt(raw.slice(ENCRYPTED_VALUE_PREFIX.length))
      if (plain === null) {
        cache.delete(key)
        storage.removeItem(key)
        return null
      }
      cache.set(key, { raw, plain })
      return plain
    },

    setItem(key, value) {
      const encrypted = vault.encrypt(value)
      if (encrypted === null) {
        cache.delete(key)
        return false
      }

      const raw = `${ENCRYPTED_VALUE_PREFIX}${encrypted}`
      if (!storage.setItem(key, raw)) {
        cache.delete(key)
        return false
      }
      cache.set(key, { raw, plain: value })
      return true
    },

    removeItem(key) {
      cache.delete(key)
      storage.removeItem(key)
    },
  }
}

interface StorageVaultSlot {
  vault?: StorageVault
}

function isStorageVaultSlot(value: unknown): value is StorageVaultSlot {
  return typeof value === 'object' && value !== null
}

/** 运行期唯一 vault（挂 AppService 全局 slot，避免多 chunk 各自生成密钥 / 复用 IV）。 */
export function getStorageVault(): StorageVault {
  const slot = getRuntimeStateSlot<StorageVaultSlot>('storageVault', isStorageVaultSlot, () => ({}))
  slot.vault ??= createStorageVault(createWxVaultHost())
  return slot.vault
}

/** 预热 / 生成密钥与 IV salt；失败不抛（加密不可用时写入 fail-closed 退化为内存态）。 */
export function prepareStorageVault(): Promise<boolean> {
  return getStorageVault().prepare()
}

/** 凭据存储用的加密适配层（AT / RT / signKey；deviceId 等非敏感项仍走明文 wxStorage）。 */
export const wxEncryptedStorage = createEncryptedStorage(wxStorage, getStorageVault())
