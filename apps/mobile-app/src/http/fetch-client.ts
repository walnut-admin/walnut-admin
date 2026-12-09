import type { BaseAPIHttpClient } from '@walnut/client/api/base'
import type { ResponseBase } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { joinApiUrl } from './url'

/**
 * D3 的传输 adapter 缝隙：用 fetch 实现 `@walnut/client` 的 `BaseAPIHttpClient` **结构接口**，
 * 不引入 axios。
 *
 * - 共享层只认接口（get / post / put / delete + 同形 config），本文件是 mobile-app 的注入点；
 *   将来接 CapacitorHttp 时换的是这一层，不是 API 模块（miniapp 另有 axios + `@wevu/web-apis` 的实现）。
 * - 响应解包沿用后端统一信封 `{ code, msg, data }`（`@walnut/contract` 的 ResponseBase）：
 *   `code === 20000` 才返回 data，其余抛 `FetchHttpError`（带业务码）。
 */
export interface FetchHttpClientOptions {
  /** 空串 = 同源相对路径（浏览器开发经 Vite proxy）；绝对地址用于原生壳 / 生产。 */
  baseURL?: string
  /** 单测注入点；默认 `globalThis.fetch`。 */
  fetch?: typeof fetch
}

export class FetchHttpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
    this.name = 'FetchHttpError'
  }
}

export function createFetchHttpClient(options: FetchHttpClientOptions = {}): BaseAPIHttpClient {
  const baseURL = options.baseURL ?? ''
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init))

  async function request<T>(method: string, url: string, data?: unknown): Promise<T> {
    const init: RequestInit = {
      method,
      // 登录态 / 设备 cookie 与 admin 同语义；匿名端点不受影响。
      credentials: 'include',
    }

    if (data !== undefined) {
      init.headers = { 'Content-Type': 'application/json' }
      init.body = JSON.stringify(data)
    }

    const response = await fetchImpl(joinApiUrl(baseURL, url), init)
    // 非 JSON 响应（网关 HTML 错误页 / 204 / 空 body）解析失败时 payload 为 undefined，
    // 错误按 HTTP status 报；业务信封只在能解析出 `{ code, msg, data }` 时生效。
    const payload = (await response.json().catch(() => undefined)) as ResponseBase<T> | undefined

    if (!response.ok || payload?.code !== WalnutAdminConstAppResponseCode.SUCCESS) {
      throw new FetchHttpError(
        payload?.code ?? response.status,
        payload?.msg ?? `HTTP ${response.status}`,
      )
    }

    return payload.data
  }

  return {
    get: <T = unknown>(config: { url: string }) => request<T>('GET', config.url),
    post: <T = unknown>(config: { url: string; data?: unknown }) =>
      request<T>('POST', config.url, config.data),
    put: <T = unknown>(config: { url: string; data?: unknown }) =>
      request<T>('PUT', config.url, config.data),
    delete: <T = unknown>(config: { url: string }) => request<T>('DELETE', config.url),
  }
}
