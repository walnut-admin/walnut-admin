import type { AxiosRequestConfig } from 'axios'
import type { Axios } from './instance'

/**
 * @description 自愈重放：把一次请求重新发出去，但**绕开 cache / throttle 两层按 URL 复用
 * 在途 promise 的去重**。
 *
 * 为什么自愈重放必须绕过去重（不变量）：
 * - cache：命中时直接返回**上一次请求的响应 promise**；`_cache_force_update` 让
 *   `if (!responsePromise || _cache_force_update)` 分支丢弃在途 promise、新建真实请求
 *   并覆写缓存占位；
 * - throttle：窗口内同 URL GET 直接复用 promise；`_throttle = 0` 让 `if (_throttle)`
 *   真值判断整段跳过。
 *
 * 典型场景（apps/admin 的 40605 设备自愈 / 40119 二次验证）：自愈前发出的同 URL 请求
 * 可能带着旧身份（旧 device cookie / 旧 token）的结果回来；重放若复用它的在途 promise，
 * 等于没有重放。只对**这一次重放**关闭去重 —— 非 GET / 没有 `_cache` / `_throttle`
 * 的请求上这两个开关是无操作。
 *
 * 本函数只改「这次请求走不走去重」，不动任何业务字段（自愈 flag / `_encrypted` 等由调用方
 * 放在 `config` 里一起带过去）。
 */
export function replayWithoutDedup<T = any, D = any>(
  client: Axios,
  config: AxiosRequestConfig<D>,
): Promise<T> {
  return client.request<T, D>({
    ...config,
    _cache_force_update: true,
    _throttle: 0,
  })
}
