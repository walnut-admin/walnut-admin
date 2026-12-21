import type { IDBPDatabase } from 'idb'
import { exportKeyToPem, generateRsaOaepKeyPair } from '@walnut/crypto-sdk'
import { getVaultDatabase, VAULT_STORE_NAME } from '../idb'

/**
 * Web 设备 RSA 私钥 non-extractable 槽位：既有 `vault/keyStore` 的 key `rsa-key-pair-v2`
 * （不升 DB version，避免旧标签阻塞）。记录存 non-extractable CryptoKey + 公钥 PEM
 * + 30 天 TTL；私钥唯一来源是这里的 CryptoKey。
 *
 * 开发阶段不保留旧装迁移：不读取可导出 PEM 私钥、不保留 pending 迁移态、不做双读。
 * 生成 / 持久化 / 校验在此；登记与 force 重登记策略留在 admin。
 */

export const DEVICE_RSA_KEYPAIR_STORAGE_KEY = 'rsa-key-pair-v2'
export const DEVICE_RSA_KEYPAIR_VERSION = 2
export const DEVICE_RSA_KEYPAIR_TTL_MS = 30 * 24 * 60 * 60 * 1000

export interface DeviceRsaKeyPairRecord {
  v: typeof DEVICE_RSA_KEYPAIR_VERSION
  /** 仅本机诊断 / 日志关联用；v1 wire 没有 kid，服务端不感知。 */
  kid: string
  /** SPKI PEM（公开）；服务端按它加密响应字段。 */
  publicKeyPem: string
  /** RSA-OAEP-SHA256 private key，`extractable:false`（不可导出）。 */
  privateKey: CryptoKey
  createdAt: number
  expiresAt: number
}

export type DeviceRsaKeyPairErrorCode = 'corrupt' | 'unsupported' | 'storage'

/** 错误 message 只含类别，不含 key / PEM / 底层异常原文（避免进日志）。 */
export class DeviceRsaKeyPairError extends Error {
  readonly code: DeviceRsaKeyPairErrorCode

  constructor(code: DeviceRsaKeyPairErrorCode) {
    super(`Device RSA key pair error (${code})`)
    this.name = 'DeviceRsaKeyPairError'
    this.code = code
  }
}

export function isDeviceRsaKeyPairError(error: unknown): error is DeviceRsaKeyPairError {
  return error instanceof DeviceRsaKeyPairError
}

interface RsaAlgorithmLike {
  name?: string
  hash?: { name?: string }
}

export function isValidDeviceRsaKeyPairRecord(value: unknown): value is DeviceRsaKeyPairRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<DeviceRsaKeyPairRecord>
  if (record.v !== DEVICE_RSA_KEYPAIR_VERSION) return false
  if (typeof record.kid !== 'string' || !/^[a-z0-9-]{8,64}$/i.test(record.kid)) return false
  if (
    typeof record.publicKeyPem !== 'string' ||
    !record.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----') ||
    !record.publicKeyPem.includes('-----END PUBLIC KEY-----')
  ) {
    return false
  }
  if (!Number.isFinite(record.createdAt) || !Number.isFinite(record.expiresAt)) return false
  if ((record.expiresAt as number) <= (record.createdAt as number)) return false

  const key = record.privateKey as CryptoKey | undefined
  if (typeof key !== 'object' || key === null) return false
  if (key.type !== 'private' || key.extractable !== false) return false
  const algorithm = key.algorithm as unknown as RsaAlgorithmLike | undefined
  if (algorithm?.name !== 'RSA-OAEP') return false
  if (algorithm.hash?.name !== undefined && algorithm.hash.name !== 'SHA-256') return false
  if (!Array.isArray(key.usages) || !key.usages.includes('decrypt')) return false
  return true
}

function assertRecord(value: unknown): DeviceRsaKeyPairRecord {
  if (!isValidDeviceRsaKeyPairRecord(value)) throw new DeviceRsaKeyPairError('corrupt')
  return value
}

function nowMs(): number {
  return Date.now()
}

function newKid(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `rsa2-${hex}`
}

export interface GenerateDeviceRsaKeyPairCandidateOptions {
  now?: () => number
  ttlMs?: number
}

/**
 * 生成新设备 RSA 密钥对：private 始终 `extractable:false`；public 按 WebCrypto 规范
 * 仍可导出 SPKI（RSA 公钥不是秘密），导出后只保留 PEM 文本 + private CryptoKey。
 * 不落任何数据由调用方通过 `createIfAbsent` 写入；失败抛 typed error（无密钥材料）。
 */
export async function generateDeviceRsaKeyPairCandidate(
  options: GenerateDeviceRsaKeyPairCandidateOptions = {},
): Promise<DeviceRsaKeyPairRecord> {
  let pair: { publicKey: CryptoKey; privateKey: CryptoKey }
  try {
    pair = await generateRsaOaepKeyPair({ extractable: false })
  } catch {
    throw new DeviceRsaKeyPairError('unsupported')
  }
  if (pair.privateKey.extractable !== false) throw new DeviceRsaKeyPairError('unsupported')

  let publicKeyPem: string
  try {
    publicKeyPem = await exportKeyToPem(pair.publicKey, 'public')
  } catch {
    // 某些运行时连非敏感公钥也按 generateKey(extractable=false) 锁住；不降级生成可导出私钥。
    throw new DeviceRsaKeyPairError('unsupported')
  }

  const createdAt = (options.now ?? nowMs)()
  const ttlMs = options.ttlMs ?? DEVICE_RSA_KEYPAIR_TTL_MS
  return {
    v: DEVICE_RSA_KEYPAIR_VERSION,
    kid: newKid(),
    publicKeyPem,
    privateKey: pair.privateKey,
    createdAt,
    expiresAt: createdAt + ttlMs,
  }
}

export interface DeviceRsaKeyPairStore {
  /**
   * 读当前记录。缺省把过期记录视作缺失并删除（既有行为）。
   * `includeExpired: true` 时保留过期记录返回（设备身份 SDK 的 TTL 续期需要旧私钥做旧钥 proof；
   * 是否过期 / 续期 / 删除由调用方决定，本 store 不静默删）。
   */
  load: (options?: { includeExpired?: boolean }) => Promise<DeviceRsaKeyPairRecord | null>
  createIfAbsent: (candidate: DeviceRsaKeyPairRecord) => Promise<DeviceRsaKeyPairRecord>
  remove: (kid?: string) => Promise<boolean>
}

export function createDeviceRsaKeyPairStore(
  db: IDBPDatabase,
  options: { now?: () => number } = {},
): DeviceRsaKeyPairStore {
  const now = options.now ?? nowMs

  async function readRaw(): Promise<unknown> {
    try {
      return await db.get(VAULT_STORE_NAME, DEVICE_RSA_KEYPAIR_STORAGE_KEY)
    } catch {
      throw new DeviceRsaKeyPairError('storage')
    }
  }

  return {
    async load(options = {}) {
      const raw = await readRaw()
      if (raw === undefined || raw === null) return null
      const record = assertRecord(raw)
      if (options.includeExpired !== true && now() >= record.expiresAt) {
        try {
          await db.delete(VAULT_STORE_NAME, DEVICE_RSA_KEYPAIR_STORAGE_KEY)
        } catch {
          // 过期 key 删除失败不影响「视作无 v2 keypair」；下次 load 仍会按过期处理。
        }
        return null
      }
      return record
    },

    async createIfAbsent(candidate) {
      assertRecord(candidate)
      const tx = db.transaction(VAULT_STORE_NAME, 'readwrite')
      try {
        const existing = await tx.store.get(DEVICE_RSA_KEYPAIR_STORAGE_KEY)
        if (existing !== undefined && existing !== null) {
          assertRecord(existing)
          await tx.done
          return existing
        }
        await tx.store.put(candidate, DEVICE_RSA_KEYPAIR_STORAGE_KEY)
        await tx.done
        return candidate
      } catch (error) {
        await tx.done.catch(() => undefined)
        if (isDeviceRsaKeyPairError(error)) throw error
        throw new DeviceRsaKeyPairError('storage')
      }
    },

    async remove(kid) {
      try {
        if (kid !== undefined) {
          const raw = await readRaw()
          if (raw === undefined || raw === null) return false
          const record = assertRecord(raw)
          if (record.kid !== kid) return false
        }
        await db.delete(VAULT_STORE_NAME, DEVICE_RSA_KEYPAIR_STORAGE_KEY)
        return true
      } catch (error) {
        if (isDeviceRsaKeyPairError(error)) throw error
        throw new DeviceRsaKeyPairError('storage')
      }
    },
  }
}

/** 单例 store（默认共享 `vault` IDB 连接）。 */
let defaultStore: Promise<DeviceRsaKeyPairStore> | null = null

export function getDeviceRsaKeyPairStore(): Promise<DeviceRsaKeyPairStore> {
  defaultStore ??= getVaultDatabase()
    .then((db) => createDeviceRsaKeyPairStore(db))
    .catch((error: unknown) => {
      defaultStore = null
      throw error instanceof DeviceRsaKeyPairError ? error : new DeviceRsaKeyPairError('storage')
    })
  return defaultStore
}
