import type { IWalnutAdminClientType } from '@walnut/contract'
import type { IOtpType } from '../const/otp.const'

import { IntersectionType } from '@nestjs/swagger'
import { WalnutAdminDecoratorFieldEnum } from '@walnut-server/decorators/field'
import { RealPickType } from '@walnut-server/utils/dto'
import { ClientType } from '@walnut/contract'
import { IdentityVerifyDTO } from '../../../dto/identity.dto'
import { otpType } from '../const/otp.const'

/**
 * DTO for sending OTP verification code
 */
export class OtpSendDTO extends RealPickType(IdentityVerifyDTO, ['identifier'] as const) {
  @WalnutAdminDecoratorFieldEnum(() => otpType, {
    swaggerOptions: { title: 'OTP Type' },
  })
  type: IOtpType
}

/**
 * DTO for verifying OTP code and authenticating
 *
 * P1-2：`clientType` 允许从登录入参声明（默认 admin-web；也可放 `x-client-type`
 * header）。服务端据此绑定 realm、选择端策略与 RT 交付通道。
 */
export class OtpVerifyDTO extends IntersectionType(OtpSendDTO, IdentityVerifyDTO) {
  /**
   * 可选性只有一个真源：装饰器的 `validateOptions.optional`（缺省跳过校验；
   * schema 侧同步为 `required: false`）。字段声明不写 `?`。
   */
  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    validateOptions: { optional: true },
    swaggerOptions: { title: 'client type (default admin-web)' },
  })
  clientType: IWalnutAdminClientType
}
