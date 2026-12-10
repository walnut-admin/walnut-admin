import type { ResponseBase } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 小程序 HTTP 接缝的**纯逻辑**部分（2026-12-10 起传输由 `@walnut/http` 承担，ADR 0041）。
 *
 * 与传输无关、因此留在这里的只有三件：
 *   · `MiniAppHttpError` —— 带后端业务码的错误类型，页面可据 `code` 做分支；
 *   · `HttpClient` —— API 模块消费的**结构接口**（get / post / put / delete），与
 *     `@walnut/client` 的 `BaseAPIHttpClient` 同形，但刻意不 import 它（那是 platform-web 包）；
 *   · `unwrapEnvelope` —— 统一信封解包（成功码判定 + 非 2xx 状态码兜底 + 字符串体解析）。
 *
 * 本文件不 import axios、不碰微信全局，单测直接覆盖信封语义；传输实例在
 * `axios-client.ts` 里用 `@walnut/http` 的 `Axios` 类构造，并把 `unwrapEnvelope` 挂成
 * `responseInterceptors`。
 */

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

/**
 * 统一信封解包：非 2xx 或业务码非 `SUCCESS` 时抛 `MiniAppHttpError`。
 *
 * `data` 的字符串兜底覆盖非 JSON content-type（小程序 XHR shim 在部分 content-type 下只给
 * `responseText`）；解析失败时信封为 `undefined`，由状态码兜底成 `HTTP <status>`。
 */
export function unwrapEnvelope<T>(statusCode: number, data: unknown): T {
  const payload: ResponseBase<T> | undefined =
    typeof data === 'string'
      ? safeJsonParse<ResponseBase<T>>(data)
      : (data as ResponseBase<T> | undefined)

  if (
    statusCode < 200 ||
    statusCode >= 300 ||
    payload?.code !== WalnutAdminConstAppResponseCode.SUCCESS
  ) {
    throw new MiniAppHttpError(payload?.code ?? statusCode, payload?.msg ?? `HTTP ${statusCode}`)
  }

  return payload.data
}

function safeJsonParse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}
