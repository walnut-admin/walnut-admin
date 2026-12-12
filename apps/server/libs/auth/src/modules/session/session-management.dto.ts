import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldDate,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'

/**
 * 会话管理 wire DTO。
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
  clientType: IWalnutAdminClientType

  @WalnutAdminDecoratorFieldString({})
  realm: IWalnutAdminRealm

  @WalnutAdminDecoratorFieldDate({})
  createdAt: Date

  @WalnutAdminDecoratorFieldDate({})
  expiresAt: Date

  @WalnutAdminDecoratorFieldDate({ swaggerOptions: { required: false, nullable: true } })
  absoluteExpiresAt: Date | null

  /**
   * 墓碑语义：RT 行的撤销原因（`revoke_reason`）。现役行恒为 null；客户端可据此
   * 区分「自然过期 / 被顶 / 被踢 / 改密 / 设备封禁」，与刷新错误 `meta.revokeReason` 同源。
   */
  @WalnutAdminDecoratorFieldString({ swaggerOptions: { required: false, nullable: true } })
  revokeReason: string | null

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
  /**
   * 保留当前会话（“退出其他设备”）；默认 false = 全端登出。
   * 可选性只有一个真源：装饰器的 `validateOptions.optional`（缺省跳过校验）+
   * `default: false`（OpenAPI 的 schema.default）。字段声明不写 `?` —— 两个真源必然漂移。
   */
  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    validateOptions: { optional: true },
  })
  keepCurrent: boolean
}

export class AuthSessionRevokeAllDTO {
  constructor(partial: Partial<AuthSessionRevokeAllDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldNumber({})
  revoked: number
}
