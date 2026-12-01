import type { ApiPath, SystemDeleted, SystemDeletedRecoverRequest } from '@walnut/api-types'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const deletedAPI = new BaseAPI<SystemDeleted>({
  baseAPI: SystemRoutes.DELETED,
})

/**
 * @description recover for manage
 */
export function recoverAPI(data: SystemDeletedRecoverRequest) {
  return getAppAxios().post<boolean>({
    url: SystemEndpointRoutes.DELETED_RECOVER satisfies ApiPath,
    data,
  })
}
