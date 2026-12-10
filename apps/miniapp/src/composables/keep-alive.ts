/**
 * 页面保活的内存缓存（keep-alive 的数据层）。
 *
 * 小程序的「keep-alive」是**原生语义**：tabBar 页用 switchTab 切换时页面实例常驻，
 * 只触发 onHide / onShow；只有 reLaunch / redirectTo / navigateBack 才会销毁实例。
 * 因此本模块只做两件原生没给的事：
 *   1. **跨实例**缓存：页面真的被销毁（reLaunch）后重建时，还能拿回上次的数据；
 *   2. **首次 / 再次**区分：有缓存就不闪骨架屏，后台静默刷新。
 *
 * 缓存是**进程内**的（Map），不写 wx.storage：keep-alive 语义只应活到本次冷启动；
 * 退出登录等「会话边界」由调用方 `clearKeepAlive()` 显式清空（见 profile 的 signout）。
 */

export interface KeepAliveEntry<T> {
  value: T
  updatedAt: number
}

type KeepAliveStore = Map<string, KeepAliveEntry<unknown>>

interface KeepAliveState {
  store: KeepAliveStore
  /** 会话代数：clearKeepAlive 自增，用来丢弃销毁前注册的 onUnload / 在途请求的迟到写入 */
  generation: number
}

/**
 * 缓存挂到 AppService 的全局对象上，而不是模块作用域：weapp-vite 的小模块归属会随
 * 引用图在「common 共享 chunk」与「页面 chunk 内联」之间变化，不能假设模块级 Map
 * 跨 chunk 是单例。实测曾出现 profile 的 `clearKeepAlive()` 清不到 home 缓存。
 * 全局对象在整个 AppService 里唯一，跨 chunk 共享；仍然只是进程内缓存，冷启动自然清空。
 */
const STORE_HOST_KEY = '__walnutMiniKeepAliveStore__'

function getState(): KeepAliveState {
  const host = globalThis as unknown as Record<string, unknown>
  const existing = host[STORE_HOST_KEY] as KeepAliveState | undefined
  if (existing && existing.store instanceof Map) return existing

  const created: KeepAliveState = { store: new Map(), generation: 0 }
  host[STORE_HOST_KEY] = created
  return created
}

/** 统一 key 形状：`页面:数据源`，避免不同页面同名 source 互相覆盖。 */
export function keepAliveKey(page: string, source: string): string {
  return `${page}:${source}`
}

/** 当前会话代数。composable 在 setup 时取一次，写缓存时带上；clear 之后旧代数写入被丢弃。 */
export function getKeepAliveGeneration(): number {
  return getState().generation
}

export function readKeepAlive<T>(key: string): T | undefined {
  return getState().store.get(key)?.value as T | undefined
}

export function hasKeepAlive(key: string): boolean {
  return getState().store.has(key)
}

/**
 * 写入缓存。`generation` 是 setup 时取的会话代数；不传表示不校验
 * （测试 / 非页面生命周期写入）。
 */
export function writeKeepAlive<T>(key: string, value: T, generation?: number): void {
  const state = getState()
  if (generation !== undefined && generation !== state.generation) return
  state.store.set(key, { value, updatedAt: Date.now() })
}

/** 让某个数据源失效（下次进入按首次加载处理）；也支持整页前缀（`page:`）。 */
export function invalidateKeepAlive(key: string): void {
  const { store } = getState()
  if (store.delete(key)) return
  const prefix = key.endsWith(':') ? key : `${key}:`
  for (const existing of store.keys()) {
    if (existing.startsWith(prefix)) store.delete(existing)
  }
}

/**
 * 清空全部缓存（退出登录 / 切换账号等会话边界）。
 * 同时推进会话代数：页面 unload / 在途请求在 clear 之前注册的回调即使稍后完成，
 * 也会因代数不匹配被丢弃，不会把刚清掉的会话数据写回来。
 */
export function clearKeepAlive(): void {
  const state = getState()
  state.generation += 1
  state.store.clear()
}
