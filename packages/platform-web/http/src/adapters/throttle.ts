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
          const responsePromise = (async () => {
            try {
              const response = await adapter(config)
              if (isBusinessSuccess(response.data)) {
                throttleAdapterCache.set(index, {
                  timestamp: Date.now(),
                  value: Promise.resolve(response),
                })
              } else {
                throttleAdapterCache.delete(index)
              }
              return response
            } catch (reason) {
              throttleAdapterCache.delete(index)
              throw reason
            }
          })()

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
