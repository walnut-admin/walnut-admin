import type { ApiPath, MeSecurityTab2Status, SystemUser } from '@walnut/api-types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from '../path'

/**
 * @description switch role
 */
export function switchRoleAPI(roleId: string) {
  return getAppAxios().patch<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_ME_SWITCH_ROLE, roleId),
  })
}

/**
 * @description Signin user detail info api
 */
export function getUserProfileAPI() {
  return getAppAxios().get<SystemUser>({
    url: SystemEndpointRoutes.USER_ME_PROFILE satisfies ApiPath,
  })
}

/**
 * @description update profile
 * 载荷不含主键（me/profile 按 token 定位当前用户），对齐 server SysUserMeDTOUpdateProfileRequest
 */
export function updateProfileAPI(data: Partial<SystemUser>) {
  return getAppAxios().put<boolean>({
    url: SystemEndpointRoutes.USER_ME_PROFILE satisfies ApiPath,
    data,
  })
}

/**
 * @description get user center security tab 2 status
 */
export function getSecurityTab2StatusAPI() {
  return getAppAxios().get<MeSecurityTab2Status>({
    url: SystemEndpointRoutes.USER_ME_SECURITY_TAB2 satisfies ApiPath,
  })
}
