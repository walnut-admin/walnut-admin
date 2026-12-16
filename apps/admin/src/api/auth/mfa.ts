import type {
  ApiPath,
  AuthMfaAvailableMethod,
  AuthMfaTotpBackupCodes,
  AuthMfaTotpBind,
  AuthMfaTotpBindRequest,
  AuthMfaTotpGenerate,
  AuthMfaTotpRegenerateBackupCodesRequest,
  AuthMfaTotpVerifyRequest,
  AuthMfaWebauthnAuthenticateOptions,
  AuthMfaWebauthnList,
  AuthMfaWebauthnRegisterOptions,
  AuthMfaWebauthnRegisterOptionsRequest,
  AuthTokenRotation,
} from '@walnut/api-types'
import type { IRequestPayload } from '../request'
import { AuthRoutes, SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from '../path'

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
  return getAppAxios().post<AuthTokenRotation>({
    url: AuthRoutes.MFA_VERIFY satisfies ApiPath,
    data: {
      trusted,
    },
  })
}

/**
 * @description generate totp
 *
 * 首次绑定 / 换绑必须带 `MFA_ENROLL` 再认证 ticket（旧口令或 OTP 通道取得）。
 * 服务端 start 腿只验不消费，bind 腿在写因子前才原子消费同一枚票。
 */
export function authMfaTotpGenerateAPI(data: { reauthToken: string }) {
  return getAppAxios().post<AuthMfaTotpGenerate>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_GENERATE satisfies ApiPath,
    data,
  })
}

/**
 * @description verify totp
 */
export function authMfaTotpVerifyAPI(data: AuthMfaTotpVerifyRequest) {
  return getAppAxios().post<AuthTokenRotation>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_VERIFY satisfies ApiPath,
    data,
  })
}

/**
 * @description bind totp
 */
export function authMfaTotpBindAPI(data: AuthMfaTotpBindRequest & { reauthToken: string }) {
  return getAppAxios().post<AuthMfaTotpBind>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_BIND satisfies ApiPath,
    data,
  })
}

/**
 * @description regenerate TOTP backup codes (one-time display; old codes invalid immediately)
 *
 * 需要 `MFA_ENROLL` 再认证 ticket + 当前 TOTP 动态码或一枚未使用的备用码作为因子证明；
 * 响应 `Cache-Control: no-store`，新码只返回一次，旧 TOTP secret / 二维码永不重显。
 */
export function authMfaTotpRegenerateBackupCodesAPI(
  data: AuthMfaTotpRegenerateBackupCodesRequest & { reauthToken: string },
) {
  return getAppAxios().post<AuthMfaTotpBackupCodes>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_REGENERATE_BACKUP_CODES satisfies ApiPath,
    data,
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
 * @description unbind totp device
 */
export function authMfaTotpUnbindAPI() {
  return getAppAxios().delete<boolean>({
    url: SystemEndpointRoutes.USER_MFA_TOTP_UNBIND satisfies ApiPath,
  })
}

/**
 * @description list current user's WebAuthn credentials (metadata only)
 */
export function authMfaWebauthnListAPI() {
  return getAppAxios().get<AuthMfaWebauthnList>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_LIST satisfies ApiPath,
  })
}

/**
 * @description unbind one of current user's WebAuthn credentials by row id
 */
export function authMfaWebauthnUnbindAPI(credentialId: string) {
  return getAppAxios().delete<boolean>({
    url: appendRoute(SystemEndpointRoutes.USER_MFA_WEBAUTHN_UNBIND, credentialId),
  })
}

/**
 * @description get webauthn register options
 */
export function authMfaWebauthnRegisterOptionsAPI(
  data: AuthMfaWebauthnRegisterOptionsRequest & { reauthToken: string },
) {
  return getAppAxios().post<AuthMfaWebauthnRegisterOptions>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_REGISTER_OPTIONS satisfies ApiPath,
    data,
  })
}

/**
 * @description verify webauthn register
 */
export function authMfaWebauthnRegisterVerifyAPI(
  data: IRequestPayload.Auth.MFA.Webauthn.RegisterVerify & { reauthToken: string },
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
  return getAppAxios().post<AuthTokenRotation>({
    url: SystemEndpointRoutes.USER_MFA_WEBAUTHN_AUTHENTICATE_VERIFY satisfies ApiPath,
    data,
  })
}
