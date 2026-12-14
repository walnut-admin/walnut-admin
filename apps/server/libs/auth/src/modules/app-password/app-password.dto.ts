import type { IOtpType } from '../otp/const/otp.const'
import {
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { RealPickType } from '@walnut-server/utils/dto'
import { IdentitySendDTO } from '../../dto/identity.dto'
import { otpType } from '../otp/const/otp.const'

/**
 * app realm 账号密码 DTO（B4）。
 *
 * 口令字段只在请求体出现：不进日志 / 审计 / 错误消息，也不提供回显。
 * 最小/最大长度只是 wire 层兜底；NFKC 归一与「不得等于标识」在 service 里做（40000）。
 */

/** `POST /auth/app/password/login` */
export class AppPasswordLoginDTO extends RealPickType(IdentitySendDTO, ['identifier'] as const) {
  @WalnutAdminDecoratorFieldEnum(() => otpType, {
    swaggerOptions: { title: 'identifier type (sms | email)' },
  })
  type: IOtpType

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
    swaggerOptions: { title: 'password', format: 'password' },
  })
  password: string
}

/** `POST /auth/app/password/set`：先用 OTP reauth 换 ticket，再带新口令 */
export class AppPasswordSetDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
    swaggerOptions: { title: 'new password', format: 'password' },
  })
  password: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'one-time reauth ticket' },
  })
  reauthToken: string
}

/** `POST /auth/app/password/change`：当前口令证明 + 新口令 */
export class AppPasswordChangeDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
    swaggerOptions: { title: 'current password', format: 'password' },
  })
  currentPassword: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 128 },
    swaggerOptions: { title: 'new password', format: 'password' },
  })
  newPassword: string
}

/** `POST /auth/app/password/reauth/otp/send`：向本人已验证的登录身份发码 */
export class AppPasswordReauthOtpSendDTO {
  @WalnutAdminDecoratorFieldEnum(() => otpType, {
    swaggerOptions: { title: 'OTP channel (sms | email)' },
  })
  type: IOtpType
}

/** `POST /auth/app/password/reauth/otp/verify` */
export class AppPasswordReauthOtpVerifyDTO {
  @WalnutAdminDecoratorFieldEnum(() => otpType, {
    swaggerOptions: { title: 'OTP channel (sms | email)' },
  })
  type: IOtpType

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { title: 'verify code' },
  })
  verifyCode: string
}
