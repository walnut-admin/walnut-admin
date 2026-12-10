import type { AxiosConfig, AxiosTransformers } from '@walnut/http/types'
import type { HttpClient } from './http-client'
import { Axios } from '@walnut/http/instance'
import { unwrapEnvelope } from './http-client'

/**
 * axios 传输层（小程序），**实例与拦截器挂载由 `@walnut/http` 提供**（2026-12-10 上收
 * platform-any 后 `platform-mini` 可合法依赖，ADR 0041）。
 *
 * 本文件只剩三件事：
 *   · 用构建期 env 的 `VITE_MINIAPP_API_BASE_URL` 作 baseURL；
 *   · `validateStatus: () => true` —— 非 2xx 也走 `responseInterceptors`，由 `unwrapEnvelope`
 *     统一判错误码（否则 axios 会把 4xx/5xx 变成 AxiosError、绕过 `MiniAppHttpError`）；
 *   · 把信封解包挂成 `responseInterceptors`，并导出与 `HttpClient` 同形的单例。
 *
 * axios 的 fetch / XMLHttpRequest / AbortController 由 `weapp.appPrelude`（`mode: 'usage'`、
 * `webRuntime: true`）在构建期按使用点注入，不写全局。若真机上 Web Runtime 注入不可用，
 * 回退 `wx.request` 时只换本文件，`http-client.ts` 的信封语义与 API 模块不动（D6）。
 */

const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

/**
 * 信封拦截器：响应拦截器是唯一解包点，`Axios.request<T>` 的返回值即业务 `data`
 * （与 admin 的 `responseInterceptors` 同一接缝形态）。
 */
const transformers: AxiosTransformers = {
  responseInterceptors: async (response) => unwrapEnvelope<unknown>(response.status, response.data),
}

/**
 * 构造参数单独导出，让单测能直接断言 baseURL / validateStatus 与信封拦截器，
 * 不必 mock axios 模块（共享 vitest 预设 `isolate: false`，文件级 mock 会跨文件泄漏）。
 */
export const miniappAxiosConfig: AxiosConfig = {
  originalConfig: {
    baseURL: apiBaseURL,
    validateStatus: () => true,
  },
  transformers,
}

export const axiosInstance = new Axios(miniappAxiosConfig)

/** 页面 / API 模块消费的单例（与 `@walnut/client` 的 `BaseAPIHttpClient` 同形）。 */
export const httpClient: HttpClient = {
  get: <T = unknown>(config: { url: string }) => axiosInstance.get<T>({ url: config.url }),
  post: <T = unknown>(config: { url: string; data?: unknown }) =>
    axiosInstance.post<T>({ url: config.url, data: config.data }),
  put: <T = unknown>(config: { url: string; data?: unknown }) =>
    axiosInstance.put<T>({ url: config.url, data: config.data }),
  delete: <T = unknown>(config: { url: string }) => axiosInstance.delete<T>({ url: config.url }),
}
