import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldDate,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { IsOptional } from 'class-validator'

/**
 * 会话管理 wire DTO（P1-5）。
 *
 * `sid` 是 RT JWT 的 32 位 hex（新会话）；`clientType` / `realm` 来自 RT 行。
 * `current=true` 表示该会话就是本次请求所用 AT 的会话。
 */
export class AuthSessionItemDTO {
  constructor(partial: Partial<AuthSessionItemDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({ swaggerOptions: { required: false, nullable: true } })
  sid: string | null

  @WalnutAdminDecoratorFieldString({})
  deviceId: string

  @WalnutAdminDecoratorFieldString({})
  clientType: string

  @WalnutAdminDecoratorFieldString({})
  realm: string

  @WalnutAdminDecoratorFieldDate({})
  createdAt: Date

  @WalnutAdminDecoratorFieldDate({})
  expiresAt: Date

  @WalnutAdminDecoratorFieldDate({ swaggerOptions: { required: false, nullable: true } })
  absoluteExpiresAt: Date | null

  @WalnutAdminDecoratorFieldBoolean({})
  current: boolean
}

export class AuthSessionListDTO {
  constructor(partial: Partial<AuthSessionListDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(AuthSessionItemDTO, { isArray: true })
  items: AuthSessionItemDTO[]
}

export class AuthSessionRevokeAllPayloadDTO {
  /** 保留当前会话（“退出其他设备”）；默认 false = 全端登出 */
  @IsOptional()
  @WalnutAdminDecoratorFieldBoolean({ swaggerOptions: { required: false, default: false } })
  keepCurrent?: boolean
}

export class AuthSessionRevokeAllDTO {
  constructor(partial: Partial<AuthSessionRevokeAllDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldNumber({})
  revoked: number
}
