import type { ApiPath } from '@walnut/api-types'
import type {
  IOtpType,
  IWalnutAdminPasswordStrengthCheckRequest,
  IWalnutAdminPasswordStrengthCheckResponse,
} from '@walnut/contract/identity'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * 忘记口令（匿名）：
 *
 * 1. `send` —— 发码；账号不存在/停用时服务端静默 no-op（不暴露枚举信号）；
 * 2. `start` —— 验码 + 返回 OPAQUE registrationResponse、一次性 resetToken 与 userName；
 * 3. `finish` —— 客户端提交 OPAQUE registrationRecord，服务端写口令并全端下线。
 */
export interface AuthPasswordForgetSendRequest {
  type: IOtpType
  identifier: string
}

export interface AuthPasswordForgetStartRequest {
  type: IOtpType
  identifier: string
  verifyCode: string
  start: string
}

export interface AuthPasswordForgetStartResponse {
  start: string
  resetToken: string
  userName: string
  expiresIn: number
}

export interface AuthPasswordForgetFinishRequest {
  resetToken: string
  finish: string
}

export function passwordForgetSendAPI(data: AuthPasswordForgetSendRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_SEND satisfies ApiPath,
    data,
  })
}

export function passwordForgetStartAPI(data: AuthPasswordForgetStartRequest) {
  return getAppAxios().post<AuthPasswordForgetStartResponse>({
    url: AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_START satisfies ApiPath,
    data,
  })
}

export function passwordForgetFinishAPI(data: AuthPasswordForgetFinishRequest) {
  return getAppAxios().post<boolean>({
    url: AuthRoutes.OPAQUE_USER_PASSWORD_FORGET_FINISH satisfies ApiPath,
    data,
  })
}

/**
 * 口令强度 / 泄露检查（k-anonymity）：只上传 SHA-1 前缀 5 位，服务端只回后缀 + 计数。
 * 公开端点（SignFree / CapFree / DeviceFree），失败由共享检查器 fail-open。
 */
export function checkPasswordStrengthAPI(data: IWalnutAdminPasswordStrengthCheckRequest) {
  return getAppAxios().post<IWalnutAdminPasswordStrengthCheckResponse>({
    url: AuthRoutes.PASSWORD_STRENGTH_CHECK satisfies ApiPath,
    data,
  })
}
