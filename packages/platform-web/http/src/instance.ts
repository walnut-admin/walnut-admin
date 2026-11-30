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
    const { requestInterceptors, responseInterceptors, responseInterceptorsCatch } = transform

    // 请求侧只挂 fulfilled：axios 单拦截器对的 rejected 位前面没有任何可抛错节点，
    // 永远不会触发（fulfilled 自己抛的错由响应侧 catch 接住，测试已钉住该事实）。
    // 不提供 rejected 参数，避免给消费者留下「在这里处理错误」的误导性 API。
    this.createRequestInterceptor(requestInterceptors)
    this.createResponseInterceptor(responseInterceptors, responseInterceptorsCatch)
  }

  private createRequestInterceptor(
    interceptor: NonNullable<AxiosTransformers['requestInterceptors']>,
  ) {
    this.instance.interceptors.request.use(interceptor)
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
