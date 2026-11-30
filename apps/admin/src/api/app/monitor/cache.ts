import type { AppMonitorCache } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { BaseAPI } from '../../base'

export const monitorCacheAPI = new BaseAPI<AppMonitorCache>({
  baseAPI: AppRoutes.MONITOR_CACHE,
})
