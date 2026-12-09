import type { HttpRequestFn } from './http-client'
import axios from 'axios'
import { toAxiosRequestConfig, toHttpResponseLike } from './axios-adapter'
import { createMiniAppHttpClient } from './http-client'

/**
 * axios 传输层（小程序）。
 *
 * 只做「HttpRequestOptions → axios → HttpResponseLike」的适配；信封解包 / 错误类型 /
 * 业务码判断全部留在 `http-client.ts` 的纯逻辑里。因此这个文件是传输层唯一的 axios
 * 接触点：将来若 `@wevu/web-apis` 的 Web Runtime 注入在真机上不可用，只换本文件为
 * `wx.request` 薄 adapter，`HttpRequestFn` 接缝与上层 API 模块不动（D6 / 回退路径）。
 *
 * baseURL 来自构建期 env（`.env` 开发 / `.env.production` 生产），src 里不硬编码地址。
 */

const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

export const axiosInstance = axios.create({
  baseURL: apiBaseURL,
  // axios 默认只 resolve 2xx，4xx/5xx 会抛 AxiosError、绕过下面纯逻辑层的
  // `MiniAppHttpError` / 状态码兜底。全放行后，非 2xx 也映射成 `HttpResponseLike`，
  // 由 `createMiniAppHttpClient` 统一决定错误码语义（与旧 `wx.request` 接缝一致）。
  validateStatus: () => true,
})

/**
 * `HttpRequestFn` 的 axios 实现：url 是 API 模块产出的 contract 相对路径，
 * axios 用实例 baseURL 补全；响应映射回 `{ statusCode, data, header }`。
 */
export const axiosRequest: HttpRequestFn = async (options) => {
  const response = await axiosInstance.request(toAxiosRequestConfig(options))

  return toHttpResponseLike({
    status: response.status,
    data: response.data,
    headers: response.headers,
  })
}

/** 页面 / API 模块消费的单例（与 `createMiniAppHttpClient` 同形）。 */
export const httpClient = createMiniAppHttpClient({
  request: axiosRequest,
})
