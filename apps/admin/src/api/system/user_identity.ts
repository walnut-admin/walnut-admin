import type {
  MeSecurityTab1Status,
  SystemUserIdentityBindRequest,
  SystemUserIdentityCheckRequest,
  SystemUserIdentityPurpose,
  SystemUserIdentityStatusRequest,
  SystemUserIdentityType,
  SystemUserIdentityVerifyRequest,
} from '@walnut/api-types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/*
 * `type` / `purpose` 是**路径参数**（server `user_identity.controller.ts` 用
 * `@Param('type')` / `@Param('purpose')` 取值，body 只剩 DTO 字段）—— 因此这里的函数签名
 * 把路径参数显式前置、body 用生成 DTO，不再把路径字段混进请求体对象。
 */

/**
 * @description get user center security tab 1 status
 */
export function getSecurityTab1StatusAPI2(purpose: SystemUserIdentityPurpose) {
  return getAppAxios().get<MeSecurityTab1Status>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_STATUS}/${purpose}`,
  })
}

/**
 * @description check user identity
 */
export function checkUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityCheckRequest,
) {
  return getAppAxios().post<boolean>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_CHECK}/${type}/${purpose}`,
    data,
  })
}

/**
 * @description bind user identity
 */
export function bindUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityBindRequest,
) {
  return getAppAxios().post<boolean>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_BIND}/${type}/${purpose}`,
    data,
  })
}

/**
 * @description unbind user identity
 */
export function unBindUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
) {
  return getAppAxios().delete<boolean>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_UNBIND}/${type}/${purpose}`,
  })
}

/**
  @description send code with otp
 */
export function sendCodeForVerifyAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
) {
  return getAppAxios().post<boolean>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_SEND_CODE}/${type}/${purpose}`,
  })
}

/**
 * @description update user identity status
 */
export function updateUserIdentityStatusAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityStatusRequest,
) {
  return getAppAxios().put<boolean>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_STATUS}/${type}/${purpose}`,
    data,
  })
}

/**
 * @description verify user identity
 */
export function verifyUserIdentityAPI(
  type: SystemUserIdentityType,
  purpose: SystemUserIdentityPurpose,
  data: SystemUserIdentityVerifyRequest,
) {
  return getAppAxios().post<boolean>({
    url: `${SystemEndpointRoutes.USER_IDENTITY_VERIFY}/${type}/${purpose}`,
    data,
  })
}
