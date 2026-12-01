import type { ApiPath, AppBackendDeps } from '@walnut/api-types'
import type { AxiosRequestConfig } from 'axios'
import { AppRoutes, AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * 演示端点的配置：url 固定为下面 `satisfies ApiPath` 的常量，`Omit<…, 'url'>` 让调用方
 * 无法用配置对象覆盖 url 绕开 paths 约束（fresh literal 带 url 直接编译红；demo 页只传
 * `_cache` / `_throttle` 之类的请求标志）。
 *
 * D 泛型保持 axios 默认值而不是 `string`：`@walnut/http` 模块增强里的
 * `_autoEncryptRequestData` 由 D 实例化，窄化成 `string` 会让持有
 * `AxiosRequestConfig<any>` 的调用方（demo 页的转发函数）不可赋值；本演示是 GET，
 * body 类型没有实际语义。
 */
type HelloRequestConfig = Omit<AxiosRequestConfig, 'url'>

/** 演示端点：GET 根路径（`AppRoutes.ROOT`）。 */
export function HelloAPI(config: HelloRequestConfig) {
  return getAppAxios().get<string>({
    url: AppRoutes.ROOT satisfies ApiPath,
    ...config,
  })
}

/** 同 {@link HelloAPI}：url 固定为 `AuthRoutes.BASE`，配置对象不得覆盖。 */
export function HelloWithTokenAPI(config: HelloRequestConfig) {
  return getAppAxios().get<string>({
    url: AuthRoutes.BASE satisfies ApiPath,
    ...config,
  })
}

export function BackendDepsAPI() {
  return getAppAxios().get<AppBackendDeps>({
    url: AppRoutes.DEPS satisfies ApiPath,
  })
}
