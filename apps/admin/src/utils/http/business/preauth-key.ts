import type {
  PreAuthKeyStore,
  StoredPreAuthKeyRecord,
} from '@walnut/client/persistent/preauth-key/index'
import type { P256Provider } from '@walnut/crypto-sdk/p256'
import type { AdminPreAuthRequestSigner } from './preauth-crypto'
import { getPreAuthKeyStore } from '@walnut/client/persistent/preauth-key/index'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import {
  createPreAuthRequestSigner,
  generatePreAuthKeyRecord,
  isUsablePreAuthKeyRecord,
} from './preauth-crypto'

/**
 * admin / desktop 设备级 pre-auth P-256（`pk1-`）生命周期组合根：IDB 槽 `preauth-p256-v1:<deviceId>`
 * 读写、新候选生成（提交前不落盘）、换 deviceId 清理、未登录 v3-pre 签名器单例。
 *
 * deviceId 取既有 `useAppStoreGeoIP().getDeviceId`（来自 `/system/device/initial` 响应，
 * 与服务端签名 DEVICE_ID cookie 同值——cookie 是 HttpOnly 不可用 JS 读）。若二者漂移（旧缓存 /
 * cookie 被清），由既有 40605 设备自愈重建；preauth 自身不做自动 device reset。
 * 登记编排（RSA PoP + `preAuthKey`）在 `app-security.ts`；本文件不 import app-security 以避环。
 */

export interface PreAuthEnrollmentHandle {
  record: StoredPreAuthKeyRecord
  /** true = 本次新生成的候选（成功登记后必须调用 persist 才落盘）。 */
  isNew: boolean
  /** 登记成功后提交本地记录：新候选 saveIfAbsent / 轮换 replace(oldKid)；失败抛错。 */
  persist: () => Promise<void>
}

export interface PreAuthKeyOptions {
  deviceId?: string | null
  store?: PreAuthKeyStore
  now?: number
  provider?: P256Provider
}

let storeOverride: PreAuthKeyStore | null = null
let signerSingleton: AdminPreAuthRequestSigner | null = null

/** 当前设备 deviceId（服务端签名 cookie 的客户端同源值；无 / 未初始化 → null）。 */
export function getCurrentPreAuthDeviceId(): string | null {
  try {
    const deviceId = useAppStoreGeoIP().getDeviceId
    return typeof deviceId === 'string' && deviceId !== '' ? deviceId : null
  } catch {
    return null
  }
}

async function resolveStore(options: PreAuthKeyOptions = {}): Promise<PreAuthKeyStore> {
  if (options.store !== undefined) return options.store
  if (storeOverride !== null) return storeOverride
  return await getPreAuthKeyStore()
}

/**
 * 读取并校验指定 deviceId 的可用 pre-auth key；损坏 / 过期 / 事实不一致 → 清掉并返回 null。
 * 只读 / 清理用途（签名器、启动检查）。
 */
export async function loadUsablePreAuthKey(
  deviceId: string,
  options: PreAuthKeyOptions = {},
): Promise<StoredPreAuthKeyRecord | null> {
  const store = await resolveStore(options)
  const raw = await store.load(deviceId)
  if (raw === null || raw === undefined) return null
  const now = options.now ?? Date.now()
  if (isUsablePreAuthKeyRecord(raw, deviceId, now)) return raw
  try {
    await store.delete(deviceId)
  } catch {
    // 清理失败不阻塞；调用方按缺失处理（会重新生成候选，saveIfAbsent 若仍失败会报错）。
  }
  return null
}

/**
 * 为登记准备 pre-auth key：复用本地可用 key，否则生成新候选（**不落盘**，登记成功后 `persist`）。
 * `forceNew`（RSA 换钥 / R2-B reset 重登记）：总是生成新候选，成功后用 `replace(oldKid)` 提交。
 * 并发首次生成由调用方 `withPreAuthKeyLock` + 存储 CAS 兜底（loser 会重新读取 winner）。
 */
export async function preparePreAuthKeyForEnrollment(
  options: PreAuthKeyOptions & { forceNew?: boolean } = {},
): Promise<PreAuthEnrollmentHandle | null> {
  const deviceId = options.deviceId === undefined ? getCurrentPreAuthDeviceId() : options.deviceId
  if (deviceId === null || deviceId === '') return null
  const store = await resolveStore(options)
  const now = options.now ?? Date.now()
  const raw = await store.load(deviceId)
  const existing = isUsablePreAuthKeyRecord(raw, deviceId, now) ? raw : null

  if (options.forceNew !== true && existing !== null) {
    return { record: existing, isNew: false, persist: async () => undefined }
  }

  const candidate = await generatePreAuthKeyRecord(deviceId, {
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    now,
  })

  const persist = async (): Promise<void> => {
    if (existing !== null) {
      const replaced = await store.replace(existing.kid, candidate)
      if (!replaced) throw new Error('[preauth] local pre-auth key changed before commit')
      return
    }
    if (raw !== null && raw !== undefined) {
      // 损坏 / 过期记录：先删掉，否则 saveIfAbsent 不会覆盖（宁可显式清掉再写新候选）。
      await store.delete(deviceId)
    }
    const written = await store.saveIfAbsent(candidate)
    if (!written.created) {
      const winner = written.record
      if (!isUsablePreAuthKeyRecord(winner, deviceId, now) || winner.kid !== candidate.kid) {
        throw new Error('[preauth] local pre-auth key commit conflict')
      }
    }
  }

  return { record: candidate, isNew: true, persist }
}

/** 清掉当前设备的本地 pre-auth key（R2-B reset 后重新登记用；登出不清）。 */
export async function clearPreAuthKeyForCurrentDevice(
  options: PreAuthKeyOptions = {},
): Promise<void> {
  const deviceId = options.deviceId === undefined ? getCurrentPreAuthDeviceId() : options.deviceId
  if (deviceId === null || deviceId === '') return
  const store = await resolveStore(options)
  try {
    await store.delete(deviceId)
  } catch {
    // best-effort：删不掉时启动/登记路径会按损坏记录先删再写。
  }
}

/** deviceId 重建（`resetDeviceId`）后清理旧设备槽，只保留新 deviceId。 */
export async function cleanupPreAuthKeysForDeviceChange(
  keepDeviceId: string | null,
): Promise<void> {
  try {
    const store = storeOverride ?? (await getPreAuthKeyStore())
    await store.deleteAllExcept(keepDeviceId)
  } catch {
    // best-effort：旧槽不再被使用（按 deviceId 命名）；清理失败不影响新设备登记。
  }
}

interface WebLocksLike {
  request: <T>(name: string, callback: () => Promise<T> | T) => Promise<T>
}

/**
 * 跨标签串行 pre-auth key 生成 + 登记 + 落盘（与 RSA initial 的设备级服务端锁互补）。
 * Web Locks 不可用（旧浏览器 / 测试）时退化为直接执行（存储 CAS + 服务端锁兜底）。
 */
export function withPreAuthKeyLock<T>(deviceId: string, task: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: WebLocksLike } }).navigator?.locks
  if (!locks || typeof locks.request !== 'function') return task()
  return locks.request(`walnut:preauth-key:${deviceId}`, task)
}

/** 未登录 v3-pre 签名器单例（由 `createAdminSigner` 每次签名调用；无 key → null → 回 v2）。 */
export function getAdminPreAuthSigner(): AdminPreAuthRequestSigner {
  signerSingleton ??= createPreAuthRequestSigner({
    getDeviceId: getCurrentPreAuthDeviceId,
    loadKey: async (deviceId) => {
      try {
        return await loadUsablePreAuthKey(deviceId)
      } catch {
        return null
      }
    },
    getUa: () => navigator.userAgent,
  })
  return signerSingleton
}

/* ------------------------------ 测试辅助 ------------------------------ */

/** 单测：替换 pre-auth key store（null = 恢复真实 IDB 单例；undefined = 同样复位）。 */
export function setPreAuthKeyStoreForTests(store: PreAuthKeyStore | null | undefined): void {
  storeOverride = store ?? null
}

/** 单测：复位 store / 签名器单例（生产代码不要调用）。 */
export function resetPreAuthKeyForTests(): void {
  storeOverride = null
  signerSingleton = null
}
