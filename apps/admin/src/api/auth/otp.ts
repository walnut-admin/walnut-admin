import type {
  ApiPath,
  AuthOtpSendRequest,
  AuthOtpVerifyRequest,
  AuthTokenPayload,
} from '@walnut/api-types'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description auth with otp
 */
export function verifyWithOTPAPI(data: AuthOtpVerifyRequest) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.OTP_VERIFY satisfies ApiPath,
    data,
  })
}

/**
 * @description send verify code email
 */
export function sendWithOTPAPI(data: AuthOtpSendRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OTP_SEND satisfies ApiPath,
    data,
  })
}
