import { IntersectionType } from '@nestjs/swagger'
import { WalnutAdminDecoratorFieldBoolean } from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorFieldObject } from '@walnut-server/decorators/field/object.decorator'
import { RealPartialType, RealPickType } from '@walnut-server/utils/dto'
import { SysUserDTOSafe } from './user.dto'

/**
 * 自助资料更新入参。**不含 `userName`**（BE-07）：userName 是登录标识
 * （OPAQUE 注册记录以 userName 作为 identifier 绑定），也是授权输入（改名必须
 * bump av）；自助修改需走管理员 / 再认证流程，不能由 `/me` 静默改写。
 * 全局 ValidationPipe（whitelist + forbidNonWhitelisted）会把提交的 userName
 * 直接判为 40099。
 */
export class SysUserMeDTOUpdateProfileRequest extends IntersectionType(
  RealPickType(SysUserDTOSafe, ['nickName'] as const),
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
