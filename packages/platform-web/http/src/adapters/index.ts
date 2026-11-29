import type { AxiosAdapter } from 'axios'
import axios from 'axios'
import { createCacheAdapter } from './cache'
import { cancelAdapter } from './cancel'
import { idAdapter } from './id'
import { createThrottleAdapter } from './throttle'

const adapter = axios.getAdapter('fetch')

export interface ComposeAdaptersOptions {
  /** Cache TTL in seconds for cache and throttle adapters. Default: 60 */
  cacheTTLSeconds?: number
  /**
   * 判定一次响应是否属于「业务成功」的谓词。
   *
   * cache / throttle 适配器只在业务成功时把响应留在缓存里；失败（含业务码非成功、非 JSON
   * 响应）必须逐出，否则重放会一直命中坏结果。
   *
   * 默认 `() => true`：本包不再认识任何业务码（`@walnut/contract` 是应用契约，不是机制），
   * 由消费方注入自己的判据（admin 在 `utils/http/core/config.ts` 传 `code === SUCCESS`）。
   */
  isBusinessSuccess?: (data: unknown) => boolean
}

export function composeAdapters(options?: ComposeAdaptersOptions): AxiosAdapter {
  const ttl = options?.cacheTTLSeconds ?? 60
  const isBusinessSuccess = options?.isBusinessSuccess ?? (() => true)

  const adapters: Array<(adapter: AxiosAdapter) => AxiosAdapter> = [
    idAdapter,
    cancelAdapter,
    createCacheAdapter(ttl, isBusinessSuccess),
    createThrottleAdapter(ttl, isBusinessSuccess),
  ]

  return adapters.reduceRight((acc, enhancer) => enhancer(acc), adapter)
}
