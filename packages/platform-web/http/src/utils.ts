/**
 * Serialize params using the provided serializer (mirrors axios internal behavior)
 */
function serializeParams(params: any, paramsSerializer?: any): string {
  if (!params) return ''

  if (paramsSerializer) {
    if (typeof paramsSerializer === 'function') return paramsSerializer(params)

    if (typeof paramsSerializer.serialize === 'function') return paramsSerializer.serialize(params)
  }

  // Fallback: standard URLSearchParams serialization.
  // 与 axios 的 buildURL 对齐：null / undefined 的参数**不参与序列化**。否则
  // `{ a: undefined }` 会被写成字面量 `a=undefined`，与 `{ a: 'undefined' }` 撞同一个
  // 缓存键（两者的真实请求 URL 并不相同）。
  if (typeof params === 'string') return params
  if (params instanceof URLSearchParams) return params.toString()
  if (Array.isArray(params)) return new URLSearchParams(params as string[][]).toString()

  const searchParams = new URLSearchParams()

  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (value === null || value === undefined) continue
    searchParams.append(key, Array.isArray(value) ? value.join(',') : String(value))
  }

  return searchParams.toString()
}

/**
 * @description build deterministic sorted url, used for `adapters` cache key
 */
export function buildSortedURL(url?: string, params?: any, paramsSerializer?: any): string {
  let builtURL = url || 'root-endpoint'

  const serialized = serializeParams(params, paramsSerializer)
  if (serialized) {
    builtURL += (builtURL.includes('?') ? '&' : '?') + serialized
  }

  const [urlPath, queryString] = builtURL.split('?')

  if (queryString) {
    const paramsPair = queryString.split('&')
    return `${urlPath}?${paramsPair.sort().join('&')}`
  }

  return builtURL
}
