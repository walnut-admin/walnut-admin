import type { AuthTokenPayload } from '@walnut/api-types'
import type { IRequestPayload } from '../request'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description auth with otp
 */
export function verifyWithOTPAPI(data: IRequestPayload.Auth.OTP.Verify) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.OTP_VERIFY,
    data,
  })
}

/**
 * @description send verify code email
 */
export function sendWithOTPAPI(data: IRequestPayload.Auth.OTP.Send) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OTP_SEND,
    data,
  })
}
