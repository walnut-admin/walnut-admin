import type { AppBackendDeps } from '@walnut/api-types'
import type { AxiosRequestConfig } from 'axios'
import { AppRoutes, AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

export function HelloAPI(config: AxiosRequestConfig<string>) {
  return getAppAxios().get<string>({
    url: '',
    ...config,
  })
}

export function HelloWithTokenAPI(config: AxiosRequestConfig<string>) {
  return getAppAxios().get<string>({
    url: AuthRoutes.BASE,
    ...config,
  })
}

export function BackendDepsAPI() {
  return getAppAxios().get<AppBackendDeps>({
    url: AppRoutes.DEPS,
  })
}
