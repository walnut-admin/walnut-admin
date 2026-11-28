import type { Ref } from 'vue'
import { enhancedAesGcmLocalStorage } from '@walnut/client/persistent/enhance/index'
import { useAppStorageAsync } from '@walnut/client/persistent/storage/async'
import { ref } from 'vue'
import { AppConstPersistKey } from '@/const/persistent'

/**
 * 持久化的 access token —— **不是 pinia store**，是 `user-auth` store 的持久化原语。
 *
 * 为什么单独成文件（2026-11 循环依赖治理）：这个值有两类读者 ——
 *
 * 1. `user-auth` store（放进 state 里；写入即落盘，与原实现同一形态）；
 * 2. 低层读取方：socket 握手头（`@/socket/index.ts`）与 monitor 心跳头（`@/hooks/web/useMonitor.ts`）。
 *    它们必须能**同步读**，又**不能** import user-auth 的 store 模块 —— store → socket / store →
 *    hooks 本来就是既有依赖，反向再 import store 就成了 `user-auth ↔ socket`、`useMonitor ↔ user-auth`
 *    两对模块级循环。
 *
 * 读取一律走 `getAccessTokenValue()`：它读的是**当前**的 ref（hydrate 之后就是带持久化 watcher
 * 的那个），因此不受「store 何时被实例化」影响。
 */
let accessTokenStorage: Ref<string | null> = ref('')

let hydration: Promise<void> | null = null

/**
 * 读出持久化值并装上写穿透 watcher（幂等）。由 `bootstrap.ts` 的 `store-hydration` 步骤 await。
 *
 * 语义与改造前 `user-auth.ts` 模块顶层的 `await useAppStorageAsync(...)` 完全一致：同一个 key、
 * 同一个初始值、同一个加密 localStorage；差别只在「谁来等」—— 从「整张 import 图被顶层 await
 * 挂住」变成「启动序列的显式一步」。这样模块求值图变回同步，TDZ 与求值顺序的侥幸彻底消失。
 */
export function hydrateAccessTokenStorage() {
  hydration ??= (async () => {
    accessTokenStorage = await useAppStorageAsync(AppConstPersistKey.ACCESS_TOKEN, '', {
      storage: enhancedAesGcmLocalStorage(true),
    })
  })()

  return hydration
}

/** 给 `user-auth` 的 `state()` 用（必须发生在 hydrate 之后，见该 store 的断言） */
export function getAccessTokenRef() {
  return accessTokenStorage
}

/** 同步读当前 token（未登录 / 已登出时为 `''`；hydrate 完成前是占位空串，启动序列保证没人早于它读） */
export function getAccessTokenValue(): string | null {
  return accessTokenStorage.value
}
