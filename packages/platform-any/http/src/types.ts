import type {
  AxiosError,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from 'axios'

export interface AxiosConfig {
  originalConfig: AxiosRequestConfig
  transformers: AxiosTransformers
}

export interface AxiosTransformers<T = any> {
  requestInterceptors?: (config: InternalAxiosRequestConfig) => Promise<InternalAxiosRequestConfig>
  responseInterceptors?: (res: AxiosResponse) => Promise<T | void>
  responseInterceptorsCatch?: <E = any>(error: AxiosError<E>) => void
}

// Augment AxiosRequestConfig with the mechanism-level private fields owned by this package.
//
// 业务类型（`ResponseBase` / `BaseListParams` / …）不在这里再导出：跨端契约的唯一归宿是
declare module 'axios' {
  // P 只用于「参数名与 axios 逐字一致」的声明合并，接口体里不需要引用它。
  // eslint-disable-next-line unused-imports/no-unused-vars
  interface AxiosRequestConfig<D = any, P = any> {
    _carryToken?: boolean
    _timestamp?: boolean
    _cache?: boolean
    _cache_force_update?: boolean
    _throttle?: number
    _cancelOnRouteChange?: boolean
    _requestId?: string
    _autoDecryptResponseData?: string[]
    _autoEncryptRequestData?: (keyof D & string)[]
    _encrypted?: boolean
    _plainData?: any
  }
}
