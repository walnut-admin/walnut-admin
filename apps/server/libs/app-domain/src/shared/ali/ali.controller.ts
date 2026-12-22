import { Controller, Get } from '@nestjs/common'

import { ApiTags } from '@nestjs/swagger'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import {
  RequireRealm,
  WalnutAdminDecoratorEncryptResponse,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { AppPermissions, Realm, SharedRoutes } from '@walnut/contract'
import { SharedAliOSSDTO } from './ali.dto'
import { SharedAliService } from './ali.service'

@Controller(SharedRoutes.ALI)
@ApiTags('shared/ali')
// realm 是账号域不是端：STS 是 shared 能力，admin / app 共用同一 controller；默认拒绝由
// @HasPermission(app:shared:ali:sts) 保证（Round17 起 app realm 内置 app-user 默认持有；
// 其他 app 角色无授权仍 → 40105），不按 clientType 复制。
// 三敏感字段用客户端设备 RSA 公钥加密（响应字段信封）：Web / Desktop 已消费；native 端
// 消费现状见 docs（miniapp 有通用字段解密 transforms 但尚无 shared API 绑定；mobile-app
// 未接响应字段 transforms）。无客户端公钥时即便有权限也会在拦截器 fail-closed 为 40012。
// app realm 的 STS policy 由 ali.service / ali.policy 收窄到 u/<userId>/（admin realm 仍 bucket 级）。
@RequireRealm(Realm.ADMIN, Realm.APP)
export class SharedAliController {
  constructor(private readonly sharedAliService: SharedAliService) {}

  @Get('/sts')
  @WalnutAdminDecoratorHasPermission(AppPermissions.SHARED.ALI.STS)
  @ApiWalnutOkResponse({
    description:
      'get Ali OSS STS token (accessKeyId/accessKeySecret/stsToken are RSA envelope payload strings)',
    DTO: SharedAliOSSDTO,
  })
  @WalnutAdminDecoratorEncryptResponse<SharedAliOSSDTO>([
    'accessKeyId',
    'accessKeySecret',
    'stsToken',
  ])
  async getSTSToken(@WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload) {
    return new SharedAliOSSDTO(await this.sharedAliService.getSTSToken(user))
  }
}
