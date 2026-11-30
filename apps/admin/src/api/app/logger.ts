import type { AppLogger, AppLoggerReadResponse } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const appLoggerAPI = new BaseAPI<AppLogger>({
  baseAPI: AppRoutes.LOGGER,
})

export function readAppLoggerMoreAPI(id: string, page: number) {
  return getAppAxios().get<AppLoggerReadResponse>({
    url: `${AppRoutes.LOGGER}/${id}?page=${page}`,
  })
}
