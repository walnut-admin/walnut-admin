import type { ApiPath, AppBackendDeps } from '@walnut/api-types'
import type { AxiosRequestConfig } from 'axios'
import { AppRoutes, AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

export function HelloAPI(config: AxiosRequestConfig<string>) {
  return getAppAxios().get<string>({
    url: AppRoutes.ROOT satisfies ApiPath,
    ...config,
  })
}

export function HelloWithTokenAPI(config: AxiosRequestConfig<string>) {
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
