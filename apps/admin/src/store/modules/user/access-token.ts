import type { Ref } from 'vue'
import { removeStorageItemsContaining } from '@walnut/client/persistent/shared'
import { ref } from 'vue'
import { AppConstPersistKey } from '@/const/persistent'
import { setSessionMarker } from '@/store/modules/user/session-marker'

/**
 * 模块级内存里的 access token —— **不是 pinia store**，是 `user-auth` store 的存储原语。
 *
 * AT 不落任何持久化存储：XSS 在页面生命周期外拿不到；刷新恢复走「sessionStorage 的
 * sessionKey + HttpOnly RT cookie + BroadcastChannel」。单独成文件是为了让 socket /
 * monitor 能**同步读**且不反向 import user-auth（循环依赖治理）。
 */
const accessTokenStorage: Ref<string | null> = ref('')

let hydration: Promise<void> | null = null

/**
 * 清理旧版本遗留的持久化 AT（幂等），发现遗留值时写一个 `HAS_SESSION` 恢复线索。
 *
 * 若旧 sessionKey 也在 localStorage，`app-security` 的迁移会把它搬进 sessionStorage；
 * 若没有 key，恢复守卫走「请求其它标签页 → 回登录页」，不进入「有 AT 但签名必失败」的半可用态。
 */
export function hydrateAccessTokenStorage() {
  hydration ??= (async () => {
    const removed = removeStorageItemsContaining(localStorage, AppConstPersistKey.ACCESS_TOKEN)

    if (removed.length > 0) {
      setSessionMarker(true)
    }
  })()

  return hydration
}

/** 给 `user-auth` 的 `state()` 用（ref 恒存在，hydrate 只负责清理遗留值） */
export function getAccessTokenRef() {
  return accessTokenStorage
}

/** 同步读当前 token（未登录 / 已登出时为 `''`） */
export function getAccessTokenValue(): string | null {
  return accessTokenStorage.value
}
