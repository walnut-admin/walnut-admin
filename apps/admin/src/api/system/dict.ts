import type { SystemDictData, SystemDictType, SystemDictTypeWithDictData } from '@walnut/api-types'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const dictTypeAPI = new BaseAPI<SystemDictType>({
  baseAPI: SystemRoutes.DICT_TYPE,
})

export const dictDataAPI = new BaseAPI<SystemDictData>({
  baseAPI: SystemRoutes.DICT_DATA,
})

// default all dict will cacahed for 10 minutes
export function getDictByTypeAPI(types: string | string[]) {
  return getAppAxios().get<SystemDictTypeWithDictData[]>({
    url: SystemEndpointRoutes.DICT_TYPE_S,
    params: { types },
    _throttle: 500,
    _cache: true,
  })
}
