import type { AxiosConfig } from '@walnut/http/types'
import type { HttpClient } from './http-client'
import { Axios } from '@walnut/http/instance'
import { configureCapRawRequest } from '@/api/cap'
import { createMiniAppBusinessLayer } from './business/layer'
import { serializeMiniAppQuery } from './params'

/**
 * axios 传输层（小程序）：实例与拦截器挂载由 `@walnut/http` 提供（ADR 0041）。
 * Round6 用户拍板 A/B（四端统一 RSA+PoP+aes-key+浏览器式签名，开发阶段直接 browser-only）：
 * **旧 signKey 回滚拦截器已删除**（server 已退役旧 native 通道，旧小程序必须升级）。本文件只剩：
 * baseURL（`VITE_MINIAPP_API_BASE_URL`）、`validateStatus: () => true`、
 * `paramsSerializer`（与签名 raw 共用 `http/params.ts` 序列化）、业务层
 * （`./business/layer` 接管请求头 / 签名 / 字段加密 / 刷新 / 自愈重放）、`HttpClient` 单例与
 * CAP raw 通道。
 */

const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

/**
 * axios 拦截器里对实例的引用：`miniappAxiosConfig` 先于 `axiosInstance` 构造；用 getter 拿
 * 实例，避免 `ts/no-use-before-define` 与 TDZ。
 */
let axiosInstanceRef: Axios | null = null

function getAxiosInstance(): Axios {
  if (!axiosInstanceRef) {
    throw new Error('[miniapp] axios instance accessed before initialization')
  }
  return axiosInstanceRef
}

export const miniappAxiosConfig: AxiosConfig = {
  originalConfig: {
    baseURL: apiBaseURL,
    validateStatus: () => true,
    // 与签名原文共用同一份 query 序列化（见 http/params.ts）；改这里必须同时改 signer。
    paramsSerializer: { serialize: serializeMiniAppQuery },
  },
  transformers: createMiniAppBusinessLayer(getAxiosInstance).transformers,
}

export const axiosInstance = new Axios(miniappAxiosConfig)
axiosInstanceRef = axiosInstance

export interface RawHttpResponse {
  status: number
  data: unknown
}

/** 原始 HTTP 请求（绕过信封解包；仅 CAP challenge / redeem 使用）。 */
export function rawHttpRequest(config: {
  method: 'GET' | 'POST'
  url: string
  data?: unknown
}): Promise<RawHttpResponse> {
  return getAxiosInstance().request<RawHttpResponse>({
    method: config.method,
    url: config.url,
    ...(config.data === undefined ? {} : { data: config.data }),
    __rawResponse: true,
    __capRequest: true,
  } as never)
}

// 打破 cap ↔ axios-client 循环：把原始请求通道注入 CAP 客户端。
configureCapRawRequest(rawHttpRequest)

/** 页面 / API 模块消费的单例（与 `@walnut/client` 的 `BaseAPIHttpClient` 同形）。 */
export const httpClient: HttpClient = {
  get: <T = unknown>(config: { url: string }) => axiosInstance.get<T>({ url: config.url }),
  post: <T = unknown>(config: { url: string; data?: unknown; headers?: Record<string, string> }) =>
    axiosInstance.post<T>({
      url: config.url,
      data: config.data,
      // 显式头（signout 快照凭据）原样下传；未提供时不改请求结构。request interceptor
      // 只在 store 有 token 时写 Authorization / RT，本地已清时不会覆盖这里的快照。
      ...(config.headers ? { headers: config.headers } : {}),
    }),
  put: <T = unknown>(config: { url: string; data?: unknown }) =>
    axiosInstance.put<T>({ url: config.url, data: config.data }),
  delete: <T = unknown>(config: { url: string }) => axiosInstance.delete<T>({ url: config.url }),
}
