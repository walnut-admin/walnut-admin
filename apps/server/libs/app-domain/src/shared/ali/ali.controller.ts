import { Controller, Get } from '@nestjs/common'

import { ApiTags } from '@nestjs/swagger'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'

import {
  RequireAccess,
  WalnutAdminDecoratorEncryptResponse,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { AppPermissions, SharedRoutes } from '@walnut/contract'
import { SharedAliOSSDTO } from './ali.dto'
import { SharedAliService } from './ali.service'

@Controller(SharedRoutes.ALI)
@ApiTags('shared/ali')
// LINK: apps/docs/src/zh-CN/content/backend/modules/app-shared.md
// 全局账号/权限模型：所有用户默认只用本人前缀 u/<userId>/；动作集由 is_read_only 属性决定（见 ali.policy.ts）。
@RequireAccess()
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
