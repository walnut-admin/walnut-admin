import { IntersectionType } from '@nestjs/swagger'
import { WalnutAdminDecoratorFieldBoolean } from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorFieldObject } from '@walnut-server/decorators/field/object.decorator'
import { RealPartialType, RealPickType } from '@walnut-server/utils/dto'
import { SysUserDTOSafe } from './user.dto'

export class SysUserMeDTOUpdateProfileRequest extends IntersectionType(
  RealPickType(SysUserDTOSafe, ['userName', 'nickName'] as const),
  RealPartialType(RealPickType(SysUserDTOSafe, ['avatar', 'description', 'gender'] as const)),
) {}

/**
 * 单种 MFA 因子的总状态行（`getUserMfaTotalStatus` 的固定形状：
 * 未绑定时 `{ status: false, verified: false }`）。
 */
export class SysUserMeMfaStatusMethodDTO {
  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: {
      title: 'whether the mfa method is enabled',
    },
  })
  status: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: {
      title: 'whether the mfa method is verified (bound)',
    },
  })
  verified: boolean
}

/**
 * `GET /system/user/me/mfa-status` 响应 —— 当前用户 totp / webauthn 两种 MFA 因子的
 * 总状态（admin `views/me/tabs/security/tab2` 消费）。
 */
export class SysUserMeMfaStatusResponseDTO {
  @WalnutAdminDecoratorFieldObject(SysUserMeMfaStatusMethodDTO, {
    swaggerOptions: {
      title: 'totp status',
    },
  })
  totp: SysUserMeMfaStatusMethodDTO

  @WalnutAdminDecoratorFieldObject(SysUserMeMfaStatusMethodDTO, {
    swaggerOptions: {
      title: 'webauthn status',
    },
  })
  webauthn: SysUserMeMfaStatusMethodDTO
}
