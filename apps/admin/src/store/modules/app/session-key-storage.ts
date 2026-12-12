/**
 * 3A 的一次性迁移：sessionKey 从 localStorage（24h 滑动）降级到 sessionStorage。
 *
 * 不迁移的后果：升级后的第一次刷新会让所有在用用户被迫重登（sessionStorage 里没有 key，
 * RT cookie 仍在但恢复守卫按计划不能「无 key 直接刷新」—— 否则会进入有 AT、所有签名请求
 * 40112 的半可用态）。迁移只搬同一份加密前 JSON（superjson 包络），TTL 原样保留。
 *
 * 失败方向是刻意的：sessionStorage 不可用时仍然删除 localStorage 里的旧值 ——
 * 凭据留在磁盘上是比「要求重登」更差的结局。
 */

/** 只依赖 Storage 的三个方法，便于单测注入内存实现。 */
export interface ISessionKeyStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export interface IMigrateLegacySessionKeyOptions {
  /** localStorage（legacy 真源） */
  local: ISessionKeyStorage
  /** sessionStorage（目标） */
  session: ISessionKeyStorage
  /** 已带 `WA__` 前缀的 storage key（由调用方用 `getStorageKey` 生成） */
  key: string
  /** 迁移发生（或仅清理 legacy）时回调；调用方用来补 `HAS_SESSION` 标记 */
  onMigrated?: () => void
}

/**
 * @returns 是否发现了 legacy 值（无论是否成功复制到 sessionStorage）
 */
export function migrateLegacySessionKeyStorage(options: IMigrateLegacySessionKeyOptions): boolean {
  const { local, session, key, onMigrated } = options

  let legacy: string | null = null
  try {
    legacy = local.getItem(key)
  } catch {
    return false
  }

  if (legacy === null) return false

  try {
    if (session.getItem(key) === null) session.setItem(key, legacy)
  } catch {
    // sessionStorage 被禁用：只做删除，走「重登」降级
  }

  try {
    local.removeItem(key)
  } catch {
    // ignore
  }

  onMigrated?.()

  return true
}
