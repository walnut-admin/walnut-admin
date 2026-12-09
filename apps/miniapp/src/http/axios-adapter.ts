/**
 * axios 传输适配中的**纯映射**（不 import axios、不碰任何运行时全局）。
 *
 * 单独成模块而不是塞进 `axios-client.ts`，是为了让单测只覆盖「HttpRequestOptions →
 * axios config」「axios response → HttpResponseLike」这两段纯逻辑 —— 单测不加载 axios，
 * 也不加载微信全局（`MIGRATION-PLAN.md` §1.4 第 4 条）。
 */
import type { HttpRequestOptions, HttpResponseLike } from './http-client'

/** axios 请求配置里本 adapter 真正用到的字段（最小结构，避免为纯函数引入 axios 类型）。 */
export interface AxiosRequestConfigLike {
  url: string
  method: HttpRequestOptions['method']
  data?: unknown
  headers?: Record<string, string>
}

/** axios 响应里本 adapter 真正用到的字段（`headers` 是 AxiosHeaders 实例或普通对象）。 */
export interface AxiosResponseLike {
  status: number
  data: unknown
  headers?: unknown
}

/**
 * `HttpRequestOptions` → axios 请求配置。
 * 缺省字段不写出（`undefined` 与「没有该字段」在 axios 侧语义一致，但测试断言更干净）。
 */
export function toAxiosRequestConfig(options: HttpRequestOptions): AxiosRequestConfigLike {
  return {
    url: options.url,
    method: options.method,
    ...(options.data === undefined ? {} : { data: options.data }),
    ...(options.header === undefined ? {} : { headers: options.header }),
  }
}

/**
 * 响应体字符串兜底解析：小程序 XHR shim 在部分 content-type 下只给 `responseText`，
 * 与旧 `http-client.ts` 的 `safeJsonParse` 保持同一语义 —— 解析失败时原样返回，
 * 交给信封校验用状态码兜底。
 */
export function parseResponseBody(data: unknown): unknown {
  if (typeof data !== 'string') {
    return data
  }

  try {
    return JSON.parse(data)
  } catch {
    return data
  }
}

/**
 * axios 响应 → `HttpResponseLike`（`wx.request` 成功回调的同形结构），
 * 让上层 `createMiniAppHttpClient` 完全不知道传输层是 axios 还是 `wx.request`。
 */
export function toHttpResponseLike(response: AxiosResponseLike): HttpResponseLike {
  return {
    statusCode: response.status,
    data: parseResponseBody(response.data),
    header: normalizeHeaders(response.headers),
  }
}

function normalizeHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object') {
    return undefined
  }

  // AxiosHeaders 在浏览器 / Node 下带 `toJSON()`；小程序 shim 若给普通对象则直接枚举。
  const toJSON = (headers as { toJSON?: unknown }).toJSON
  const source =
    typeof toJSON === 'function'
      ? (toJSON.call(headers) as Record<string, unknown>)
      : (headers as Record<string, unknown>)

  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) {
      continue
    }
    normalized[key] = Array.isArray(value) ? value.join(', ') : String(value)
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined
}
