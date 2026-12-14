import type { AxiosRequestConfig } from 'axios'
import type { Axios } from './instance'

/**
 * @description 自愈重放：把一次请求重新发出去，但**绕开 cache / throttle 两层按 URL 复用
 * 在途 promise 的去重**。
 *
 * 为什么自愈重放必须绕过去重（不变量）：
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
