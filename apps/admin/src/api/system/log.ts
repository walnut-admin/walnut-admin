import type {
  SystemDevice,
  SystemLogAuth,
  SystemLogOperate,
  SystemLogOperateSnapshot,
} from '@walnut/api-types'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const logOperateAPI = new BaseAPI<SystemLogOperate>({
  baseAPI: SystemRoutes.LOG_OPERATE,
})

export function getLogOperateSnapshotAPI(id: string) {
  return getAppAxios().get<SystemLogOperateSnapshot>({
    url: SystemEndpointRoutes.LOG_OPERATE_SNAPSHOT.replace(':id', id),
  })
}

export function getLogOperateDeviceAPI(id: string) {
  return getAppAxios().get<SystemDevice>({
    url: SystemEndpointRoutes.LOG_OPERATE_DEVICE.replace(':id', id),
  })
}

export const logAuthAPI = new BaseAPI<SystemLogAuth>({
  baseAPI: SystemRoutes.LOG_AUTH,
})
