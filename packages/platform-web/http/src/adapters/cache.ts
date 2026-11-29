import type { AxiosAdapter, AxiosPromise } from 'axios'
import { LRUCache } from 'lru-cache'
import { buildSortedURL } from '../utils'

const CAPACITY = 100

/**
 * @param cacheTTLSeconds 缓存 TTL（秒）
 * @param isBusinessSuccess 判定响应是否业务成功的谓词（由消费方注入，本包不认识业务码）
 */
export function createCacheAdapter(
  cacheTTLSeconds: number,
  isBusinessSuccess: (data: unknown) => boolean,
) {
  const cacheTTL = 1000 * cacheTTLSeconds
  const cacheAdapterCache = new LRUCache<string, AxiosPromise>({ ttl: cacheTTL, max: CAPACITY })

  return function cacheAdapter(adapter: AxiosAdapter): AxiosAdapter {
    return async (config) => {
      const { url, method, params, paramsSerializer, _cache, _cache_force_update } = config

      if (method === 'get' && _cache) {
        // build the index according to the url and params
        const index = buildSortedURL(url, params, paramsSerializer)

        let responsePromise = cacheAdapterCache.get(index)

        if (!responsePromise || _cache_force_update) {
          responsePromise = (async () => {
            try {
              const response = await adapter(config)
              if (!isBusinessSuccess(response.data)) cacheAdapterCache.delete(index)

              return response
            } catch (reason) {
              cacheAdapterCache.delete(index)
              throw reason
            }
          })()

          // put the promise for the non-transformed response into cache as a placeholder
          cacheAdapterCache.set(index, responsePromise)

          return responsePromise
        }

        // turbo-console-disable-next-line
        console.info('Axios Cache', `Axios HIT CACHE: key => ${index}`)

        return responsePromise
      }

      return await adapter(config)
    }
  }
}
