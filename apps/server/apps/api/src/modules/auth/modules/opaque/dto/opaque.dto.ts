import type { IOpaqueClientError } from '@walnut/contract/identity'
import { ApiProperty, IntersectionType } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorValidatorUuid } from '@walnut-server/decorators/validator'
import { RealPickType } from '@walnut-server/utils/dto'
import { OpaqueClientError } from '@walnut/contract/identity'
import { SysUserDTOSafe } from '@/modules/system/user/dto/user.dto'

/**
 * C6 注记：登录口令长度（`@walnut/contract` 的 LOGIN_MIN_LENGTH..LOGIN_MAX_LENGTH）
 * **不在本文件校验**，也加不进来 —— OPAQUE 的 `start` / `finish` 是协议消息
 * （客户端派生后的 base64 记录），明文口令从未离开客户端；对它们套 8..80 会直接
 * 拒绝合法注册 / 改密消息。服务端不存在「新口令」字段可校验（C1 已把曾经的
 * 明文说明写进 admin `api/request.d.ts`）。口令长度的真正执行点是持有明文的
 * admin 表单（C6 三处已统一引用 contract 常量）。若要求服务端硬约束，需要让
 * 客户端额外上报明文或其长度 —— 那会破坏 OPAQUE 的「服务端不见明文」前提，
 * 属产品/安全拍板项，未在 C6 实施。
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

// C5：客户端错误码值集上收 `@walnut/contract/identity`（DTO 只保留 swagger 文档面）；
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

export class AuthOpaqueStartSignUpDTO extends AuthOpaqueStartDTO {}

export class AuthOpaqueFinishSignUpDTO extends AuthOpaqueFinishDTO {}

export class AuthOpaqueStartChangePasswordDTO extends AuthOpaqueStartDTO {}

export class AuthOpaqueFinishChangePasswordDTO extends AuthOpaqueFinishDTO {}

// B7a：管理端按 user 主键定位 —— PG 侧唯一标识是 id（uuid），_id 随 Safe 层剔除。
// id 是这三个 DTO 的唯一定位键，不用 SysUserDTO 上「list 查询可选过滤」的可选声明，
// 在此按必填 uuid 重声明。ApiProperty 纯文档元数据：没有它 swagger 反射出的三个
// ForAdmin DTO 全是空 schema（openapi-typescript 生成 Record<string, never> 废类型）
class AuthOpaqueAdminUserIdDTO {
  @WalnutAdminDecoratorValidatorUuid()
  @ApiProperty({ type: String, format: 'uuid', title: 'user id (uuid)' })
  id: string
}

export class AuthOpaqueStartChangePasswordForAdminDTO extends IntersectionType(
  AuthOpaqueAdminUserIdDTO,
  AuthOpaqueStartDTO,
) {}

export class AuthOpaqueFinishChangePasswordForAdminDTO extends IntersectionType(
  AuthOpaqueAdminUserIdDTO,
  AuthOpaqueFinishDTO,
) {}

export class AuthOpaqueClearPasswordForAdminDTO extends AuthOpaqueAdminUserIdDTO {}
