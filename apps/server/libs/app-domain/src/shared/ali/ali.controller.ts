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
// LINK: apps/docs/src/zh-CN/content/backend/modules/app-shared.md
// realm 是账号域不是端：两域共用不按 clientType 复制；app STS 前缀收窄见 ali.policy.ts。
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
