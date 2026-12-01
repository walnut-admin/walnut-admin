import type {
  ApiPath,
  AuthMfaAvailableMethod,
  AuthMfaTotpBind,
  AuthMfaTotpBindRequest,
  AuthMfaTotpGenerate,
  AuthMfaTotpVerifyRequest,
  AuthMfaWebauthnAuthenticateOptions,
  AuthMfaWebauthnRegisterOptions,
  AuthMfaWebauthnRegisterOptionsRequest,
  AuthTokenPayload,
} from '@walnut/api-types'
import type { IRequestPayload } from '../request'
import { AuthRoutes, SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description get mfa status
 */
export function authMfaStatusAPI() {
  return getAppAxios().get<AuthMfaAvailableMethod[]>({
    url: AuthRoutes.MFA_STATUS satisfies ApiPath,
  })
}

/**
 * @description verify mfa status
 */
export function authMfaVerifyAPI(trusted: boolean) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.MFA_VERIFY satisfies ApiPath,
    data: {
      trusted,
    },
  })
}

/**
 * @description generate totp
 *
 * server `POST /system/user/mfa/totp/generate` 没有 `@Body()`（totp.controller.ts:51-58：
 * 只用 user + deviceId），旧的 `{ name }` 请求体被全局 ValidationPipe 白名单静默忽略 ——
 * C1 起本函数不再带 data 参数，避免再写出「看起来传了、服务端收不到」的调用。
 */
export function authMfaTotpGenerateAPI() {
  return getAppAxios().post<AuthMfaTotpGenerate>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_GENERATE satisfies ApiPath,
  })
}

/**
 * @description verify totp
 */
export function authMfaTotpVerifyAPI(data: AuthMfaTotpVerifyRequest) {
  return getAppAxios().post<AuthTokenPayload>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY satisfies ApiPath,
    data,
  })
}

/**
 * @description bind totp
 */
export function authMfaTotpBindAPI(data: AuthMfaTotpBindRequest) {
  return getAppAxios().post<AuthMfaTotpBind>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_BIND satisfies ApiPath,
    data,
  })
}

/**
 * @description unbind totp
 */
export function authMfaTotpUnbindAPI() {
  return getAppAxios().delete<boolean>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_UNBIND satisfies ApiPath,
  })
}

/**
 * @description update totp status
 */
export function authMfaTotpUpdateStatusAPI(status: boolean) {
  return getAppAxios().put<boolean>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_STATUS satisfies ApiPath,
    data: {
      status,
    },
  })
}

/**
 * @description get webauthn register options
 */
export function authMfaWebauthnRegisterOptionsAPI(data: AuthMfaWebauthnRegisterOptionsRequest) {
  return getAppAxios().post<AuthMfaWebauthnRegisterOptions>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_REGISTER_OPTIONS satisfies ApiPath,
    data,
  })
}

/**
 * @description verify webauthn register
 */
export function authMfaWebauthnRegisterVerifyAPI(
  data: IRequestPayload.Auth.MFA.Webauthn.RegisterVerify,
) {
  return getAppAxios().post<boolean>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_REGISTER_VERIFY satisfies ApiPath,
    data,
  })
}

/**
 * @description get webauthn authenticate options
 */
export function authMfaWebauthnAuthenticateOptionsAPI() {
  return getAppAxios().post<AuthMfaWebauthnAuthenticateOptions>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_OPTIONS satisfies ApiPath,
  })
}

/**
 * @description verify webauthn authenticate
 */
export function authMfaWebauthnAuthenticateVerifyAPI(
  data: IRequestPayload.Auth.MFA.Webauthn.AuthenticateVerify,
) {
  return getAppAxios().post<AuthTokenPayload>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY satisfies ApiPath,
    data,
  })
}
