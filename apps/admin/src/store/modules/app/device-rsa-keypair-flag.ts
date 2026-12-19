/**
 * Phase B 设备 RSA non-extractable 迁移的显式灰度开关（默认关闭）。
 *
 * 旧安装**不会**自动迁移：在浏览器 console 执行
 *   localStorage.setItem('WA__DEVICE_RSA_KEYPAIR_V2_MIGRATION', '1')
 * 后刷新，下一次 `setupSign()` 才会尝试旧 PEM → 新 non-extractable keypair +
 * `force` 重登记 + 新私钥验证 + 清旧 PEM。开关是**一次性**的：读取后立即移除，
 * 避免失败回滚的旧安装每次启动都反复 force 重登记；未完成的 pending 槽位会在
 * 下次启动自动续完（不依赖开关）。
 */
export const DEVICE_RSA_KEYPAIR_MIGRATION_FLAG = 'WA__DEVICE_RSA_KEYPAIR_V2_MIGRATION'

export interface MigrationFlagStorage {
  getItem: (key: string) => string | null
  removeItem: (key: string) => void
}

export function takeDeviceRsaKeyPairMigrationFlag(
  storage: MigrationFlagStorage | undefined = typeof localStorage === 'undefined'
    ? undefined
    : localStorage,
): boolean {
  if (!storage) return false
  try {
    if (storage.getItem(DEVICE_RSA_KEYPAIR_MIGRATION_FLAG) !== '1') return false
    storage.removeItem(DEVICE_RSA_KEYPAIR_MIGRATION_FLAG)
    return true
  } catch {
    return false
  }
}
