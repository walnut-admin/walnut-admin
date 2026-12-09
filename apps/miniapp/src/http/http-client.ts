import type { ResponseBase } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { joinApiUrl } from './url'

/**
 * `apps/docs` 的 `plans/mobile-miniapp-plan` D3（传输 adapter 缝隙）：用注入的 `request`
 * 实现与 `@walnut/client` 的 `BaseAPIHttpClient` **同形**的结构接口。
 *
 * 刻意**不 import `@walnut/client`**（哪怕只 import type）：
 *   - 它属于 platform-web，platform-mini 的 boundaries allow 表只放 mini / any；
 *   - 小程序没有 DOM / XHR，消费那个包会把浏览器假设带进来。
 * 形状（get / post / put / delete + `{ url, data? }` 配置）由本文件独立声明；
 * 结构类型保证 API 模块在两端可以共用同一套调用写法。
 *
 * 本文件是纯逻辑：`request` 由注入的函数提供，单测传假实现即可，不加载微信运行时。
 */

/** 与 `wx.request` 的 Option 同形的**最小**子集（只声明本 adapter 真正用到的字段）。 */
export interface HttpRequestOptions {
  url: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  data?: unknown
  header?: Record<string, string>
}

/** 与 `wx.request` 成功回调同形的最小子集。 */
export interface HttpResponseLike<T = unknown> {
  statusCode: number
  data: T
  header?: Record<string, string>
}

export type HttpRequestFn = (options: HttpRequestOptions) => Promise<HttpResponseLike>

/** 与 mobile-app 的 FetchHttpError 同族：带后端业务码，页面可据 code 做分支。 */
export class MiniAppHttpError extends Error {
  // 不用构造函数参数属性：ts.json 的 `erasableSyntaxOnly` 禁止它（Node 类型剥离只支持
  // 可擦除语法，本 app 的 tsconfig 起步于 ts.json）。
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'MiniAppHttpError'
    this.code = code
  }
}

export interface HttpClient {
  get: <T = unknown>(config: { url: string }) => Promise<T>
  post: <T = unknown>(config: { url: string; data?: unknown }) => Promise<T>
  put: <T = unknown>(config: { url: string; data?: unknown }) => Promise<T>
  delete: <T = unknown>(config: { url: string }) => Promise<T>
}

export interface MiniAppHttpClientOptions {
  /** 空串 = 同源相对路径（仅 H5 构建有意义）；小程序走绝对地址。 */
  baseURL?: string
  /** 注入点：生产传传输层适配函数（axios / `wx.request`），单测传假函数。 */
  request: HttpRequestFn
}

export function createMiniAppHttpClient(options: MiniAppHttpClientOptions): HttpClient {
  const baseURL = options.baseURL ?? ''

  async function request<T>(
    method: HttpRequestOptions['method'],
    url: string,
    data?: unknown,
  ): Promise<T> {
    const response = await options.request({
      url: joinApiUrl(baseURL, url),
      method,
      ...(data === undefined ? {} : { data }),
    })

    // 传输层（dataType=json 的默认行为）通常已反序列化；字符串兜底处理非 JSON content-type。
    const payload: ResponseBase<T> | undefined =
      typeof response.data === 'string'
        ? safeJsonParse<ResponseBase<T>>(response.data)
        : (response.data as ResponseBase<T> | undefined)

    if (
      response.statusCode < 200 ||
      response.statusCode >= 300 ||
      payload?.code !== WalnutAdminConstAppResponseCode.SUCCESS
    ) {
      throw new MiniAppHttpError(
        payload?.code ?? response.statusCode,
        payload?.msg ?? `HTTP ${response.statusCode}`,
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

function safeJsonParse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}
