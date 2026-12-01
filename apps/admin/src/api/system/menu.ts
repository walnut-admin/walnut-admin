import type { ApiPath, SystemMenu, SystemMenuTreeResponse } from '@walnut/api-types'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

// menu 是 OpenAPI codegen 一期第一个走通全链的模块：T 直连 @walnut/api-types 的生成别名
// （server SysMenuDTOSafe 的 wire 真源），手写 IModels.SystemMenu 不再作为本模块的契约。
export const menuAPI = new BaseAPI<SystemMenu>({
  baseAPI: SystemRoutes.MENU,
})

// get tree data for menu page
export function getMenuTreeAPI() {
  return getAppAxios().get<SystemMenuTreeResponse>({
    url: SystemEndpointRoutes.MENU_TREE satisfies ApiPath,
  })
}
