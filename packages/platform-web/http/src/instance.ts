import type { AxiosError, AxiosInstance, AxiosRequestConfig } from 'axios'
import type { AxiosConfig, AxiosTransformers } from './types'
import axios from 'axios'

export class Axios {
  private readonly instance: AxiosInstance

  constructor(options: AxiosConfig) {
    this.instance = axios.create(options.originalConfig)
    this.createInterceptors(options.transformers)
  }

  private createInterceptors(transform: AxiosTransformers) {
    const {
      requestInterceptors,
      requestInterceptorsCatch,
      responseInterceptors,
      responseInterceptorsCatch,
    } = transform

    this.createRequestInterceptor(requestInterceptors, requestInterceptorsCatch)
    this.createResponseInterceptor(responseInterceptors, responseInterceptorsCatch)
  }

  private createRequestInterceptor(
    interceptor: AxiosTransformers['requestInterceptors'],
    error?: AxiosTransformers['requestInterceptorsCatch'],
  ) {
    this.instance.interceptors.request.use(interceptor, error)
  }

  private createResponseInterceptor(
    interceptor: AxiosTransformers['responseInterceptors'],
    error?: AxiosTransformers['responseInterceptorsCatch'],
  ) {
    this.instance.interceptors.response.use(interceptor, error)
  }

  // axios 1.21 的 `request<T, R, D, P>` 用条件类型表达返回值
  // （`R extends AxiosResponseDefault ? AxiosResponse<…> : R`）。传 `R = T` 时条件在泛型上下文里
  // 无法归约（TS 的已知限制），直接返回会得到 `Promise<AxiosResponseResult<T, T, …>>`。
  // 公开重载保持精确的 `Promise<T>`，实现签名用 `unknown` 承接底层返回值（无断言、无 any）；
  // 运行时行为不变：响应拦截器已把 AxiosResponse 解包成 T。
  request<T = any, D = any>(config: AxiosRequestConfig<D>): Promise<T>
  request<T = any, D = any>(config: AxiosRequestConfig<D>): Promise<unknown> {
    return this.instance.request<T, T, D>(config)
  }

  isCancel(err: AxiosError) {
    return axios.isCancel(err)
  }

  get<T, D = any>(config: AxiosRequestConfig<D>) {
    return this.request<T, D>({ ...config, method: 'GET' })
  }

  post<T, D = any>(config: AxiosRequestConfig<D>) {
    return this.request<T, D>({ ...config, method: 'POST' })
  }

  put<T, D = any>(config: AxiosRequestConfig<D>) {
    return this.request<T, D>({ ...config, method: 'PUT' })
  }

  patch<T, D = any>(config: AxiosRequestConfig<D>) {
    return this.request<T, D>({ ...config, method: 'PATCH' })
  }

  delete<T, D = any>(config: AxiosRequestConfig<D>) {
    return this.request<T, D>({ ...config, method: 'DELETE' })
  }
}
