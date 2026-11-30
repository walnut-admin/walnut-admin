import type { AxiosRequestConfig } from 'axios'
import { replayWithoutDedup } from '@walnut/http/replay'
import { getAppAxios } from './instance'

/**
 * 自愈重放的**应用层出口**：绑定 admin 的 `AppAxios` 单例，策略文件只调本函数。
 *
 * 为什么需要这层（C2 单向缝）：`@walnut/http` 的实例构造面只许在构造点 import；自愈文件
 * 不许直接拿包入口。包机制（`@walnut/http/replay`）负责「这次重放绕开 cache / throttle
 * 的在途 promise」，admin 负责「重放哪个实例的哪个 config」。
 *
 * `replayWithoutDedup` 会把 `_cache_force_update` 置 true、`_throttle` 置 0 —— 详见包内
 * `src/replay.ts` 的不变量说明。E2E U8（设备自愈）守此行为。
 */
export function replayAppRequest<T = any>(config: AxiosRequestConfig): Promise<T> {
  return replayWithoutDedup<T>(getAppAxios(), config)
}
