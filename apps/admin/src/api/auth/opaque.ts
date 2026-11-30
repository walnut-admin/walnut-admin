import type {
  AuthOpaqueClientErrorRequest,
  AuthOpaqueFinishChangePasswordRequest,
  AuthOpaqueFinishSignInRequest,
  AuthOpaqueStartChangePasswordRequest,
  AuthOpaqueStartSignInRequest,
  AuthTokenPayload,
} from '@walnut/api-types'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description opaque login start
 */
export function opaqueLoginStartAPI(data: AuthOpaqueStartSignInRequest) {
  return getAppAxios().post<string>({
    url: AuthRoutes.OPAQUE_USER_LOGIN_START,
    data,
  })
}

/**
 * @description opaque login finish
 */
export function opaqueLoginFinishAPI(data: AuthOpaqueFinishSignInRequest) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.OPAQUE_USER_LOGIN_FINISH,
    data,
  })
}

/**
 * @description opaque login client error
 */
export function opaqueLoginClientErrorAPI(data: AuthOpaqueClientErrorRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_LOGIN_CLIENT_ERROR,
    data,
  })
}

/**
 * @description opaque change password start
 */
export function opaqueChangePasswordStartAPI(data: AuthOpaqueStartChangePasswordRequest) {
  return getAppAxios().post<string>({
    url: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_START,
    data,
  })
}

/**
 * @description opaque change password finish
 */
export function opaqueChangePasswordFinishAPI(data: AuthOpaqueFinishChangePasswordRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_FINISH,
    data,
  })
}
