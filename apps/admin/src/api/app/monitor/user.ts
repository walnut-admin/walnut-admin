import type { AppMonitorUser } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'
import { BaseAPI } from '../../base'

export const monitorUserAPI = new BaseAPI<AppMonitorUser>({
  model: 'app',
  section: 'monitor/user',
})

export function forceQuitAPI(id: string) {
  return getAppAxios().delete({
    url: `${AppRoutes.MONITOR_USER}/force-quit/${id}`,
  })
}
