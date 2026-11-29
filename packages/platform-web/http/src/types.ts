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
  requestInterceptorsCatch?: (error: Error) => void
  responseInterceptors?: (res: AxiosResponse) => Promise<T | void>
  responseInterceptorsCatch?: <E = any>(error: AxiosError<E>) => void
}

// Augment AxiosRequestConfig with the mechanism-level private fields owned by this package.
//
// 业务类型（`ResponseBase` / `BaseListParams` / …）不在这里再导出：跨端契约的唯一归宿是
// `@walnut/contract`（ADR 0004），消费方直接 import，本包不做包装层。
//
// axios 1.21 起第二个泛型是 **params 类型**（`AxiosRequestConfig<D, P>`），不再是响应类型，
// 声明合并要求类型参数名逐字一致（否则 TS2428）。`_autoDecryptResponseData` 因此退回
// `string[]` —— 旧写法 `keyof R & string` 在 axios 1.16（config 只有 D 一个泛型）下实际也
// 恒等于 `string`，这里是保持既有语义而不是放宽约束。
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
