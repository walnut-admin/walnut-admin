import type { ApiPath, components, MeMfaStatus, SystemUser } from '@walnut/api-types'
import type { RoleModeType } from '@walnut/contract/role'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute, fillRoute } from '../path'

/**
 * `PUT /system/user/me/profile` 入参（server `SysUserMeDTOUpdateProfileRequest`）。
 * BE-07：不含 `userName`（登录标识不可自助修改，多传会被 40099 拒绝）。
 */
export type SystemUserProfileUpdateRequest =
  components['schemas']['SysUserMeDTOUpdateProfileRequest']

/**
 * @description switch role
 */
export function switchRoleAPI(roleId: string) {
  return getAppAxios().patch<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_ME_SWITCH_ROLE, roleId),
  })
}

/**
 * @description switch role mode (self); caller must refresh access token afterwards
 */
export function switchRoleModeAPI(roleMode: RoleModeType) {
  return getAppAxios().patch<boolean>({
    url: fillRoute(SystemEndpointRoutes.USER_ME_SWITCH_ROLE_MODE, { roleMode }),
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
 * 载荷不含主键与 userName（me/profile 按 token 定位当前用户），对齐 server SysUserMeDTOUpdateProfileRequest
 */
export function updateProfileAPI(data: SystemUserProfileUpdateRequest) {
  return getAppAxios().put<boolean>({
    url: SystemEndpointRoutes.USER_ME_PROFILE satisfies ApiPath,
    data,
  })
}

/**
 * @description get current user MFA factor status (totp / webauthn)
 */
export function getMfaStatusAPI() {
  return getAppAxios().get<MeMfaStatus>({
    url: SystemEndpointRoutes.USER_ME_MFA_STATUS satisfies ApiPath,
  })
}
