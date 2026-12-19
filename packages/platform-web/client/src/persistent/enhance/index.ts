import type { IStorageAsync } from '@walnut/types/storage'
import type { WebStorageVault } from '../storage-vault/web'
import { watob, wbtoa } from '@walnut/client/browser/window/base64'
import { getStorageVault } from '../idb'
import { asyncLocalStorage, syncLocalStorage } from '../storage/localStorage'
import { withSyncConditionalEncryption } from './sync'

type VaultResolver = () => Promise<WebStorageVault>

/**
 * `enhancedAesGcmLocalStorage(true)` 的持久化层 = Web 端 `storage-vault` adapter（storage-sdk 核心 + 平台迁移）：non-extractable
 * keyring + v2 记录（AAD）；旧 `aes-gcm-master` 密文首读自动迁移并删旧 key；损坏/错 key
 * 抛 typed error（不吞 null），写后回读校验失败回滚旧值；`clear()` 仅清本 namespace；
 * `removeItem` 运行时为 async（`await` 仍等待落盘）；`length`/`key()` 仍为 localStorage 视图。
 */
function createVaultBackedStorage(resolveVault: VaultResolver): IStorageAsync {
  const raw = {
    get length() {
      return localStorage.length
    },
    async clear() {
      await (await resolveVault()).clear()
    },
    async getItem(key: string) {
      return (await resolveVault()).get(key)
    },
    async setItem(key: string, value: string) {
      await (await resolveVault()).set(key, value)
    },
    async removeItem(key: string) {
      await (await resolveVault()).remove(key)
    },
    key(index: number) {
      return localStorage.key(index)
    },
  }
  return raw satisfies IStorageAsync
}

/**
 * @description AES-GCM encrypted localStorage backed by `@walnut/storage-sdk`
 * (non-extractable keyring + v2 records + legacy extractable-key migration).
 * `forceEncrypt=false` keeps the historical pass-through view.
 */
export function enhancedAesGcmLocalStorage(
  forceEncrypt = false,
  resolveVault: VaultResolver = getStorageVault,
) {
  return forceEncrypt ? createVaultBackedStorage(resolveVault) : asyncLocalStorage
}

/**
 * @description base64 atob/btoa encode/decode for localStorage
 */
export function enhancedBase64LocalStorage(forceEncrypt = false) {
  return withSyncConditionalEncryption(
    syncLocalStorage,
    {
      encrypt: (plain) => wbtoa(plain),
      decrypt: (encoded) => watob(encoded),
    },
    () => forceEncrypt,
  )
}
