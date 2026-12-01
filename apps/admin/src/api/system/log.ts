import type {
  SystemDevice,
  SystemLogAuth,
  SystemLogOperate,
  SystemLogOperateSnapshot,
} from '@walnut/api-types'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'
import { fillRoute } from '../path'

export const logOperateAPI = new BaseAPI<SystemLogOperate>({
  baseAPI: SystemRoutes.LOG_OPERATE,
})

export function getLogOperateSnapshotAPI(id: string) {
  return getAppAxios().get<SystemLogOperateSnapshot>({
    url: fillRoute(SystemEndpointRoutes.LOG_OPERATE_SNAPSHOT, { id }),
  })
}

export function getLogOperateDeviceAPI(id: string) {
  return getAppAxios().get<SystemDevice>({
    url: fillRoute(SystemEndpointRoutes.LOG_OPERATE_DEVICE, { id }),
  })
}

export const logAuthAPI = new BaseAPI<SystemLogAuth>({
  baseAPI: SystemRoutes.LOG_AUTH,
})
