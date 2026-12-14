import type { AxiosAdapter, AxiosPromise, InternalAxiosRequestConfig } from 'axios'
import { LRUCache } from 'lru-cache'
import { buildSortedURL } from '../utils'

interface RecordedCache {
  timestamp: number
  value?: AxiosPromise
}

const CAPACITY = 100

/**
 * @param cacheTTLSeconds 缓存 TTL（秒）
 * @param isBusinessSuccess 判定响应是否业务成功的谓词（由消费方注入，本包不认识业务码）
 */
export function createThrottleAdapter(
  cacheTTLSeconds: number,
  isBusinessSuccess: (data: unknown) => boolean,
) {
  const cacheTTL = 1000 * cacheTTLSeconds
  const throttleAdapterCache = new LRUCache<string, RecordedCache>({ ttl: cacheTTL, max: CAPACITY })

  return function throttleAdapter(adapter: AxiosAdapter): AxiosAdapter {
    return async (config) => {
      const { url, method, params, paramsSerializer, _throttle } = config

      if (_throttle) {
        const recordCacheWithRequest = (index: string, config: InternalAxiosRequestConfig) => {
          // holder 让异步回调能拿到「本次请求的 promise」做身份比较（先建 promise 再回填；
          // 回调最早也在微任务里执行，回填一定已完成）。
          const holder: { promise?: AxiosPromise } = {}

          const responsePromise = (async () => {
            try {
              const response = await adapter(config)

              // 只在「当前记录仍是本次请求」时改写：旧请求晚到的结果不能覆盖/逐出
              // 同 key 上更新的一次请求（LRU 过期后重发、并发窗口边界都会出现这种交错）。
              const isCurrent = throttleAdapterCache.get(index)?.value === holder.promise

              if (isBusinessSuccess(response.data)) {
                if (isCurrent) {
                  throttleAdapterCache.set(index, {
                    timestamp: Date.now(),
                    value: Promise.resolve(response),
                  })
                }
              } else if (isCurrent) {
                throttleAdapterCache.delete(index)
              }

              return response
            } catch (reason) {
              if (throttleAdapterCache.get(index)?.value === holder.promise) {
                throttleAdapterCache.delete(index)
              }
              throw reason
            }
          })()

          holder.promise = responsePromise

          throttleAdapterCache.set(index, {
            timestamp: Date.now(),
            value: responsePromise,
          })

          return responsePromise
        }

        const index = buildSortedURL(url, params, paramsSerializer)

        const now = Date.now()
        const cachedRecord = throttleAdapterCache.get(index) || { timestamp: now }

        if (method === 'get') {
          if (now - cachedRecord.timestamp <= _throttle) {
            const responsePromise = cachedRecord.value
            if (responsePromise) return responsePromise
          }

          return recordCacheWithRequest(index, config)
        }
      }

      return await adapter(config)
    }
  }
}
