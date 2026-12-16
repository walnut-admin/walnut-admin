import type { IOpaqueClientError, IOtpType } from '@walnut/contract/identity'
import { ApiProperty, IntersectionType } from '@nestjs/swagger'
import { IdentityVerifyDTO } from '@walnut-server/auth'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorValidatorUuid } from '@walnut-server/decorators/validator'
import { RealPickType } from '@walnut-server/utils/dto'
import { OpaqueClientError, OpaqueIdentifierType, OtpType } from '@walnut/contract/identity'
import { SysUserDTOSafe } from '@/modules/system/user/dto/user.dto'

/**
 * 注记：登录口令长度（`@walnut/contract` 的 LOGIN_MIN_LENGTH..LOGIN_MAX_LENGTH）
 * **不在本文件校验**，也加不进来 —— OPAQUE 的 `start` / `finish` 是协议消息
 * （客户端派生后的 base64 记录），明文口令从未离开客户端；对它们套 8..80 会直接
 * 拒绝合法注册 / 改密消息。服务端不存在「新口令」字段可校验（已把曾经的
 * 明文说明写进 admin `api/request.d.ts`）。口令长度的真正执行点是持有明文的
 * admin 表单（三处已统一引用 contract 常量）。若要求服务端硬约束，需要让
 * 客户端额外上报明文或其长度 —— 那会破坏 OPAQUE 的「服务端不见明文」前提，
 * 属产品/安全策略，未在 实施。
 */
class AuthOpaqueStartDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'start',
    },
  })
  start: string
}

class AuthOpaqueFinishDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'finish',
    },
  })
  finish: string
}

export class AuthOpaqueStartSignInDTO extends IntersectionType(
  RealPickType(SysUserDTOSafe, ['userName']),
  AuthOpaqueStartDTO,
) {}

// ─── 统一 OPAQUE 登录（admin + app 双域 / userName·email·sms 解析） ─────────

export class AuthOpaqueUnifiedStartLoginDTO extends AuthOpaqueStartDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 1, maxLen: 255 },
    transformOptions: { req: { trim: true } },
    swaggerOptions: { title: 'identifier' },
  })
  identifier: string

  @WalnutAdminDecoratorFieldEnum(() => OpaqueIdentifierType, {
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'identifierType',
      description:
        'Optional; when omitted it is auto-detected (contains @ -> email, phone shape -> sms, otherwise userName)',
    },
  })
  identifierType?: (typeof OpaqueIdentifierType)[keyof typeof OpaqueIdentifierType]
}

export class AuthOpaqueUnifiedStartLoginResultDTO {
  constructor(partial: Partial<AuthOpaqueUnifiedStartLoginResultDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  start: string

  /** Canonical account userName (OPAQUE identifiers.client on finish) */
  @WalnutAdminDecoratorFieldString({})
  identifier: string
}

/** `GET /auth/opaque/user/status` 响应：口令身份状态（set / usable / resetRequired） */
export class AuthOpaquePasswordStatusDTO {
  constructor(partial: Partial<AuthOpaquePasswordStatusDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({})
  set: boolean

  @WalnutAdminDecoratorFieldBoolean({})
  usable: boolean

  @WalnutAdminDecoratorFieldBoolean({})
  resetRequired: boolean
}

// 客户端错误码值集上收 `@walnut/contract/identity`（DTO 只保留 swagger 文档面）；
// enum 形态不变（对象映射），openapi 的 enum 数组逐字一致。
export class AuthOpaqueFinishSignInDTO extends IntersectionType(
  RealPickType(SysUserDTOSafe, ['userName']),
  AuthOpaqueFinishDTO,
) {}

export class AuthOpaqueClientErrorDTO extends RealPickType(SysUserDTOSafe, ['userName']) {
  @WalnutAdminDecoratorFieldEnum(() => OpaqueClientError, {
    swaggerOptions: {
      title: 'clientError',
    },
  })
  clientError: IOpaqueClientError
}

/**
 * 敏感口令操作的再认证票据（`/auth/opaque/user/reauth/*` 领取）。
 * register / change-password 的 start 与 finish 都要求同一枚 ticket：start 只验不消费，
 * finish 原子消费。没有它 = 仅凭 AT 就能替换登录口令。
 */
class AuthOpaqueReauthTicketFieldDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'one-time re-auth ticket (from /auth/opaque/user/reauth/*)',
    },
  })
  reauthToken: string
}

export class AuthOpaqueStartSignUpDTO extends IntersectionType(
  AuthOpaqueStartDTO,
  AuthOpaqueReauthTicketFieldDTO,
) {}

export class AuthOpaqueFinishSignUpDTO extends IntersectionType(
  AuthOpaqueFinishDTO,
  AuthOpaqueReauthTicketFieldDTO,
) {}

export class AuthOpaqueStartChangePasswordDTO extends IntersectionType(
  AuthOpaqueStartDTO,
  AuthOpaqueReauthTicketFieldDTO,
) {}

export class AuthOpaqueFinishChangePasswordDTO extends IntersectionType(
  AuthOpaqueFinishDTO,
  AuthOpaqueReauthTicketFieldDTO,
) {}

// ─── 再认证：OPAQUE 旧口令 / 已验证身份的 OTP ──────────────────────────

export class AuthOpaqueReauthStartDTO extends AuthOpaqueStartDTO {}
export class AuthOpaqueReauthFinishDTO extends AuthOpaqueFinishDTO {}

class AuthOpaqueOtpChannelDTO {
  @WalnutAdminDecoratorFieldEnum(() => OtpType, {
    swaggerOptions: {
      title: 'OTP Type',
    },
  })
  type: IOtpType
}

export class AuthOpaqueReauthOtpSendDTO extends AuthOpaqueOtpChannelDTO {}

export class AuthOpaqueReauthOtpVerifyDTO extends IntersectionType(
  AuthOpaqueOtpChannelDTO,
  RealPickType(IdentityVerifyDTO, ['verifyCode']),
) {}

export class AuthOpaqueReauthTicketDTO {
  constructor(partial: Partial<AuthOpaqueReauthTicketDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  reauthToken: string

  @WalnutAdminDecoratorFieldNumber({})
  expiresIn: number
}

// ─── 忘记口令（匿名 OTP → OPAQUE 重置） ─────────────────────────────────

export class AuthPasswordForgetSendDTO extends IntersectionType(
  AuthOpaqueOtpChannelDTO,
  RealPickType(IdentityVerifyDTO, ['identifier']),
) {}

export class AuthPasswordForgetStartDTO extends IntersectionType(
  AuthOpaqueOtpChannelDTO,
  RealPickType(IdentityVerifyDTO, ['identifier', 'verifyCode']),
  AuthOpaqueStartDTO,
) {}

export class AuthPasswordForgetFinishDTO extends AuthOpaqueFinishDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'one-time password reset token (from password/forget/start)',
    },
  })
  resetToken: string
}

export class AuthPasswordForgetStartResultDTO {
  constructor(partial: Partial<AuthPasswordForgetStartResultDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({})
  start: string

  @WalnutAdminDecoratorFieldString({})
  resetToken: string

  // OPAQUE 客户端 finishRegistration 的 identifiers.client 必须与服务端的
  // createRegistrationResponse(userIdentifier) 逐字一致 —— 账号名由服务端下发。
  @WalnutAdminDecoratorFieldString({})
  userName: string

  @WalnutAdminDecoratorFieldNumber({})
  expiresIn: number
}

// 管理端按 user 主键定位 —— PG 侧唯一标识是 id（uuid），_id 随 Safe 层剔除。id 是这三个 DTO 的唯一定位键，不用 SysUserDTO 上「list 查询可选过滤」的可选声明，
// 在此按必填 uuid 重声明。ApiProperty 纯文档元数据：没有它 swagger 反射出的三个
// ForAdmin DTO 全是空 schema（openapi-typescript 生成 Record<string, never> 废类型）
class AuthOpaqueAdminUserIdDTO {
  @WalnutAdminDecoratorValidatorUuid()
  @ApiProperty({ type: String, format: 'uuid', title: 'user id (uuid)' })
  id: string
}

/**
 * 2B：管理端敏感操作的可选原因（≤ 200 字符）。
 * 只进审计（`[AuthAudit] admin_sensitive` / sys_log_operate 的请求体），不落新列；
 * 未提供时服务层用机器枚举（`admin-password-change` 等）。
 */
class AuthOpaqueAdminReasonDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true, maxLen: 200 },
    swaggerOptions: { title: 'reason' },
  })
  reason?: string
}

export class AuthOpaqueStartChangePasswordForAdminDTO extends IntersectionType(
  AuthOpaqueAdminUserIdDTO,
  AuthOpaqueStartDTO,
  AuthOpaqueAdminReasonDTO,
) {}

export class AuthOpaqueFinishChangePasswordForAdminDTO extends IntersectionType(
  AuthOpaqueAdminUserIdDTO,
  AuthOpaqueFinishDTO,
  AuthOpaqueAdminReasonDTO,
) {}

export class AuthOpaqueClearPasswordForAdminDTO extends IntersectionType(
  AuthOpaqueAdminUserIdDTO,
  AuthOpaqueAdminReasonDTO,
) {}
