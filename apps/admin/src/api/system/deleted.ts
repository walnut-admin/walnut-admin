import type { SystemDeleted, SystemDeletedRecoverRequest } from '@walnut/api-types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const deletedAPI = new BaseAPI<SystemDeleted>({
  model: 'system',
  section: 'deleted',
})

/**
 * @description recover for manage
 */
export function recoverAPI(data: SystemDeletedRecoverRequest) {
  return getAppAxios().post<boolean>({
    url: SystemEndpointRoutes.DELETED_RECOVER,
    data,
  })
}
