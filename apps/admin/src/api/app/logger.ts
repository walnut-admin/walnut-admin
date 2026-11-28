import type { AppLogger, AppLoggerReadResponse } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'
import { BaseAPI } from '../base'

export const appLoggerAPI = new BaseAPI<AppLogger>({
  model: 'app',
  section: 'logger',
})

export function readAppLoggerMoreAPI(id: string, page: number) {
  return getAppAxios().get<AppLoggerReadResponse>({
    url: `${AppRoutes.LOGGER}/${id}?page=${page}`,
  })
}
