import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract/security'
import {
  SecurityRoutes,
  SystemRoutes,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut/contract'
import { http } from '@/http/http'

/**
 * Round7 P0：一次性高风险 step-up ticket（mobile-app）。
 *
 * 40119 的 `meta.challengeId` 由守卫在拒绝目标请求时签发（绑定 user/device/sid/realm/
 * action/resource/bodyHash）。凭证通过 `POST /security/sensitive/verify` 换取一次性
 * ticket（`{ ticket, expiresAt }`，TTL 45s）→ runtime 自动带 `X-Sign-Ticket` 重放目标请求一次。
 * 不再有 15 分钟设备级授权，也就不存在「只确认一下」的无凭据放行。
 */
export type MobileStepUpVerifyMethod = 'mfa' | 'sms' | 'email'

export interface MobileSensitiveVerifyRequest {
  level: IWalnutAdminConstSecurityLevel
  operationType: IWalnutAdminConstSecuritySensitiveType
  method: MobileStepUpVerifyMethod
  credential: string
  challengeId: string
}

export interface MobileSensitiveTicket {
  ticket: string
  expiresAt: number
}

export function verifySensitiveAPI(data: MobileSensitiveVerifyRequest) {
  return http.post<MobileSensitiveTicket>({
    url: SecurityRoutes.SENSITIVE_VERIFY,
    data,
  })
}

/**
 * 给当前用户的**安全身份**发验证码（sms → phoneNumber/security；email → emailAddress/security）。
 * 与 admin VerifyAuth 弹窗走同一端点 / 同一 purpose（security），否则会发到登录身份上。
 */
export function sendSecurityCodeAPI(channel: 'sms' | 'email') {
  const type =
    channel === 'sms'
      ? WalnutAdminConstSysUserIdentityType.PHONE_NUMBER
      : WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS

  return http.post<boolean>({
    url: `${SystemRoutes.USER_IDENTITY}/send-code/${type}/${WalnutAdminConstSysUserIdentityPurpose.SECURITY}`,
  })
}
