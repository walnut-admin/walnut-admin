import type { AxiosRequestConfig } from 'axios'
import { composeAdapters } from '@walnut/http/adapters/index'
import { isSuccessEnvelope } from '@walnut/request/code-policy'
import { useAppEnvProxy, useAppEnvSeconds } from '@/hooks/app/useAppEnv'
import { AxiosQsParamsSerializer } from '../params'

const { axiosTimeout: axiosTimeoutSeconds, axiosCache: axiosCacheSeconds } = useAppEnvSeconds()

const { httpUrl } = useAppEnvProxy()

/**
 * 业务成功判据：cache / throttle 适配器只缓存 `code === SUCCESS` 的响应。
 *
 * 复用 `@walnut/request/code-policy` 的 `isSuccessEnvelope` —— 与响应拦截器共享同一 SUCCESS 来源
 *（`@walnut/contract`），不再在 admin 本地维护第二份判据。适配器拿到的 `response.data` 可能是
 * 已解析对象、也可能是未解析 JSON 字符串；解析失败按「非成功」处理。
 */
export const originalConfig: AxiosRequestConfig = {
  baseURL: httpUrl,

  withCredentials: true,

  paramsSerializer: {
    // default, string array use comma to join into string
    // ['a', 'b'] => 'a,b'
    serialize: AxiosQsParamsSerializer,
  },

  // time out, default is 10s
  timeout: Number(axiosTimeoutSeconds) * 1000,

  // adapter
  adapter: composeAdapters({
    cacheTTLSeconds: Number(axiosCacheSeconds),
    isBusinessSuccess: isSuccessEnvelope,
  }),

  _cancelOnRouteChange: true,
}
