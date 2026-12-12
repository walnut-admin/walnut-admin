import type {
  ApiPath,
  AuthOpaqueClientErrorRequest,
  AuthOpaqueFinishChangePasswordRequest,
  AuthOpaqueFinishSignInRequest,
  AuthOpaqueStartChangePasswordRequest,
  AuthOpaqueStartSignInRequest,
  AuthTokenPayload,
} from '@walnut/api-types'
import type { IOtpType } from '@walnut/contract/identity'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description opaque login start
 */
export function opaqueLoginStartAPI(data: AuthOpaqueStartSignInRequest) {
  return getAppAxios().post<string>({
    url: AuthRoutes.OPAQUE_USER_LOGIN_START satisfies ApiPath,
    data,
  })
}

/**
 * @description opaque login finish
 */
export function opaqueLoginFinishAPI(data: AuthOpaqueFinishSignInRequest) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.OPAQUE_USER_LOGIN_FINISH satisfies ApiPath,
    data,
  })
}

/**
 * @description opaque login client error
 */
export function opaqueLoginClientErrorAPI(data: AuthOpaqueClientErrorRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_LOGIN_CLIENT_ERROR satisfies ApiPath,
    data,
  })
}

/**
 * @description opaque change password start
 */
export function opaqueChangePasswordStartAPI(data: AuthOpaqueStartChangePasswordRequest) {
  return getAppAxios().post<string>({
    url: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_START satisfies ApiPath,
    data,
  })
}

/**
 * @description opaque change password finish
 */
export function opaqueChangePasswordFinishAPI(data: AuthOpaqueFinishChangePasswordRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_CHANGE_PASSWORD_FINISH satisfies ApiPath,
    data,
  })
}

/**
 *敏感口令操作的再认证（旧口令 OPAQUE 交换，不签发 token）。
 *
 * 返回的一次性 `reauthToken` 必须随 register / change-password 的 start 与 finish
 * 一起提交；服务端 start 只验、finish 原子消费。
 */
export function opaqueReauthStartAPI(data: { start: string }) {
  return getAppAxios().post<string>({
    url: AuthRoutes.OPAQUE_USER_REAUTH_START satisfies ApiPath,
    data,
  })
}

export function opaqueReauthFinishAPI(data: { finish: string }) {
  return getAppAxios().post<{ reauthToken: string; expiresIn: number }>({
    url: AuthRoutes.OPAQUE_USER_REAUTH_FINISH satisfies ApiPath,
    data,
  })
}

/**
 * OTP 通道的再认证（无口令 / 口令不可用）。
 *
 * `send` 只发往账号上**已绑定且已验证**的登录邮箱/手机号（服务端按 userId 解析，
 * 不接受任意地址）；`verify` 成功后返回与旧口令通道同形的一次性 ticket。
 */
export function opaqueReauthOtpSendAPI(data: { type: IOtpType }) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_REAUTH_OTP_SEND satisfies ApiPath,
    data,
  })
}

export function opaqueReauthOtpVerifyAPI(data: { type: IOtpType; verifyCode: string }) {
  return getAppAxios().post<{ reauthToken: string; expiresIn: number }>({
    url: AuthRoutes.OPAQUE_USER_REAUTH_OTP_VERIFY satisfies ApiPath,
    data,
  })
}
