import type {
  ApiPath,
  EndpointQuery,
  SystemDictData,
  SystemDictType,
  SystemDictTypeWithDictData,
} from '@walnut/api-types'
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
export function getDictByTypeAPI(types: string[]) {
  return getAppAxios().get<SystemDictTypeWithDictData[]>({
    url: SystemEndpointRoutes.DICT_TYPE_S satisfies ApiPath,
    // 生成物把 `types` 声明为 string[]（server 侧 ParseArrayPipe 按 ',' 切分）；
    // admin 的 qs 序列化同样是 arrayFormat: 'comma'，单值数组与裸串在 wire 上等价。
    params: { types } satisfies EndpointQuery<typeof SystemEndpointRoutes.DICT_TYPE_S, 'GET'>,
    _throttle: 500,
    _cache: true,
  })
}
