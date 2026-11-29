import type { AxiosRequestConfig } from 'axios'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { composeAdapters } from '@walnut/http/adapters/index'
import { useAppEnvProxy, useAppEnvSeconds } from '@/hooks/app/useAppEnv'
import { AxiosQsParamsSerializer } from '../params'

const { axiosTimeout: axiosTimeoutSeconds, axiosCache: axiosCacheSeconds } = useAppEnvSeconds()

const { httpUrl } = useAppEnvProxy()

/**
 * 业务成功判据：cache / throttle 适配器只缓存 `code === SUCCESS` 的响应。
 *
 * 适配器拿到的 `response.data` 可能是已解析对象、也可能是未解析 JSON 字符串
 * （fetch adapter 的行为取决于 responseType），两种形态都要认；解析失败按「非成功」处理
 * （与迁移前 `parseResponseCode` 的 `null !== SUCCESS` 等价）。
 */
function isBusinessSuccess(data: unknown) {
  try {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data
    return (
      (parsed as { code?: number } | null | undefined)?.code ===
      WalnutAdminConstAppResponseCode.SUCCESS
    )
  } catch {
    return false
  }
}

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
    isBusinessSuccess,
  }),

  _cancelOnRouteChange: true,
}
