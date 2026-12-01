import type { AppMonitorUser } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../../base'
import { appendRoute } from '../../path'

export const monitorUserAPI = new BaseAPI<AppMonitorUser>({
  baseAPI: AppRoutes.MONITOR_USER,
})

export function forceQuitAPI(id: string) {
  return getAppAxios().delete({
    url: appendRoute(AppRoutes.MONITOR_USER_FORCE_QUIT, id),
  })
}
