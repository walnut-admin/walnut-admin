/**
 * keep-alive 的 ref 快照 / 恢复纯函数（不依赖 wevu / 小程序全局，便于单测）。
 * `useKeepAliveRefs` 只负责把生命周期钩子接到这两个函数上。
 */

export interface KeepAliveValueRef<T = unknown> {
  value: T
}

export function snapshotRefValues(
  refs: Record<string, KeepAliveValueRef>,
): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {}
  for (const [name, ref] of Object.entries(refs)) snapshot[name] = ref.value
  return snapshot
}

/** 把缓存里的同名值写回 ref；缓存缺的键保持 ref 当前值。 */
export function applyCachedRefValues(
  refs: Record<string, KeepAliveValueRef>,
  cached: Record<string, unknown>,
): void {
  const cachedKeys = Object.keys(cached)
  for (const [name, ref] of Object.entries(refs)) {
    if (cachedKeys.includes(name)) ref.value = cached[name]
  }
}
