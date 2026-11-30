import type {
  AuthOpaqueFinishChangePasswordForAdminRequest,
  AuthOpaqueStartChangePasswordForAdminRequest,
  SystemUser,
} from '@walnut/api-types'
import { AuthRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const userAPI = new BaseAPI<SystemUser>({
  baseAPI: SystemRoutes.USER,
})

/**
 * @description clear password
 */
export function clearPasswordAPI(data: { id: string }) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_ADMIN_PASSWORD_CLEAR,
    data,
  })
}

/**
 * @description update password start
 */
export function updatePasswordStartAPI(data: AuthOpaqueStartChangePasswordForAdminRequest) {
  return getAppAxios().post<string>({
    url: AuthRoutes.OPAQUE_ADMIN_PASSWORD_UPDATE_START,
    data,
  })
}

/**
 * @description update password finish
 */
export function updatePasswordFinishAPI(data: AuthOpaqueFinishChangePasswordForAdminRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_ADMIN_PASSWORD_UPDATE_FINISH,
    data,
  })
}
