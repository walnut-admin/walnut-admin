import { getRuntimeStateSlot } from '@/runtime-state'

/**
 * 小程序 storage 统一适配层（同步 API，fail-closed）。
 *
 * 安全边界（AU-12 / W-23）：wx 同步 storage 是 per-小程序+用户的明文 KV（无 Keychain /
 * Keystore API）；异步 `wx.setStorage({ encrypt: true })` 只有异步接口且密钥由微信客户端
 * 管理，不能直接替换同步读取链路。敏感凭据的加密由 `./storage-crypto` 承担（AES-256-GCM，
 * 密钥落独立文件）；本层只做类型 / 异常 / 回读 / 删除 tombstone 等 fail-closed 加固。
 */
export interface KeyValueStorage {
  getItem: (key: string) => string | null
  /** 返回是否真正写入持久层：`false` 时调用方退化为内存态。 */
  setItem: (key: string, value: string) => boolean
  removeItem: (key: string) => void
}

type StorageTombstones = Map<string, string>

function isStorageTombstones(value: unknown): value is StorageTombstones {
  return value instanceof Map
}

/**
 * 删除失败时被遮挡的「键 → 旧值」。挂 AppService 全局对象（见 runtime-state），
 * 避免 weapp-vite 多 chunk 内联导致各 chunk 的模块级 Map 不是单例。
 */
function getTombstones(): StorageTombstones {
  return getRuntimeStateSlot('storageTombstones', isStorageTombstones, () => new Map())
}

function readRaw(key: string): string | null {
  try {
    const value: unknown = wx.getStorageSync(key)
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

export function createWxStorage(): KeyValueStorage {
  function getItem(key: string): string | null {
    const raw = readRaw(key)
    if (raw === null) return null
    return getTombstones().get(key) === raw ? null : raw
  }

  function removeItem(key: string): void {
    try {
      wx.removeStorageSync(key)
    } catch {
      // 由下方回读决定是否进入 tombstone。
    }

    const after = readRaw(key)
    if (after === null) {
      getTombstones().delete(key)
      return
    }

    // 删除未生效（API 异常 / 宿主忽略）：遮挡旧值，并尽力物理覆写为空串。
    getTombstones().set(key, after)
    try {
      wx.setStorageSync(key, '')
    } catch {
      // tombstone 仍在，当前 AppService 生命周期内 getItem 不会读到旧值。
    }
    if (readRaw(key) === null) getTombstones().delete(key)
  }

  function setItem(key: string, value: string): boolean {
    if (value.length === 0) {
      removeItem(key)
      return true
    }

    try {
      wx.setStorageSync(key, value)
    } catch {
      // 配额满 / 隐私模式 / 宿主未实现：调用方保留内存态。
      return false
    }

    // 回读确认：宿主静默丢弃写入时也不能让调用方误以为已持久化。
    if (readRaw(key) !== value) return false

    getTombstones().delete(key)
    return true
  }

  return { getItem, setItem, removeItem }
}

/** 运行期共享实例（方法每次读全局 `wx`，单测可在模块加载后再 stub）。 */
export const wxStorage = createWxStorage()
