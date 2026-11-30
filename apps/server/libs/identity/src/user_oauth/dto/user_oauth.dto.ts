import type { IWalnutAdminConstSysUserOAuthProvider } from '@walnut/contract/identity'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminConstSysUserOAuthProvider } from '@walnut/contract/identity'
import { Expose } from 'class-transformer'
import { WalnutAdminCommonBasicModel } from '../../shared/base.model'

// 批 4 结构重构：schema/ 并入 dto/（原 schema/user_oauth.schema.ts 的 SysUserOAuthModel
// 改名 SysUserOAuthDTOBase，WalnutAdminConstSysUserOAuthProvider 及其类型随基座类一并
// 搬入），装饰器与字段本体零改动
//
// C5：provider 值集上收 `@walnut/contract/identity`（对象形态，值逐字不变），
// 本文件只消费 + re-export，保持 `@walnut-server/identity` 的既有 import 面。
export {
  type IWalnutAdminConstSysUserOAuthProvider,
  WalnutAdminConstSysUserOAuthProvider,
} from '@walnut/contract/identity'

export class SysUserOAuthDTOBase extends WalnutAdminCommonBasicModel {
  @Expose()
  userId: string

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSysUserOAuthProvider, {
    swaggerOptions: {
      title: 'oauth provider',
    },
  })
  provider: IWalnutAdminConstSysUserOAuthProvider

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'oauth provider id',
    },
  })
  providerId: string

  @WalnutAdminDecoratorFieldBoolean({
    default: true,
    swaggerOptions: {
      title: 'what is it?',
    },
  })
  status: boolean
}

export class SysUserOauthDto extends SysUserOAuthDTOBase {
  constructor(partial: Partial<SysUserOauthDto>) {
    super()
    Object.assign(this, partial)
  }
}
