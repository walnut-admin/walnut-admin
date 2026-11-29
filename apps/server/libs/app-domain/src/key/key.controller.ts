import type { WalnutTxContext } from '@walnut-server/db'
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  SetMetadata,
  UseGuards,
} from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminDecoratorHasRole } from '@walnut-server/guards'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import { AppRoutes, Role } from '@walnut/contract'

import type { AppKeyTypeConstType } from './key.const'
import { plainToInstance } from 'class-transformer'
import { AppKeyCurrentResponseDTO, AppKeyDTOInit, AppKeyDTOSafe } from './dto/key.dto'
import { AppKeyTypeConst } from './key.const'
import { AppKeyCurrentGuard } from './key.current.guard'
import { AppKeyService } from './key.service'

/** P0-6：key 管理面读权限点（root 短路；只在 RSA_PAIR 视图上生效，见 AppKeyCurrentGuard） */
const Permissions = {
  READ: 'app:key:read',
} as const

/**
 * B4 迁移（controller 层，模板同 demo）：事务句柄 `ctx.dbSession` → `ctx.em`；
 * 响应组装 `.toObject()` 移除（PG 实体即 POJO），统一 plainToInstance(DTO, entity)。
 */
@Controller(AppRoutes.KEY)
@ApiTags('app/key')
export class AppKeyController {
  constructor(private readonly appKeyService: AppKeyService) {}

  @Get('current/:type')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'type', description: 'key type enum', enum: AppKeyTypeConst })
  @ApiWalnutOkResponse({
    description:
      'get current app key public face (publicKeyPem for RSA_PAIR / keyB64 for AES_KEY_URL)',
    DTO: AppKeyCurrentResponseDTO,
  })
  @UseGuards(AppKeyCurrentGuard)
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, Permissions.READ)
  async getCurrent(
    @Param('type', new WalnutAdminPipeParamEnum(AppKeyTypeConst))
    type: AppKeyTypeConstType,
  ) {
    return this.appKeyService.getCurrent(type)
  }

  @Post('init')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasRole(Role.ROOT)
  // F-18（DOC-07）：init / rotate 的 200 此前无 schema（handler 返回 plainToInstance 后的 key 行）。
  @ApiWalnutOkResponse({
    description:
      'initialize the first app key of a type (root only; the private key never leaves the server)',
    DTO: AppKeyDTOSafe,
  })
  async init(@Body() dto: AppKeyDTOInit) {
    const { type } = dto
    return plainToInstance(AppKeyDTOSafe, await this.appKeyService.initFirst(type))
  }

  @Post('rotate/:type')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasRole(Role.ROOT)
  @WalnutTx()
  @ApiParam({ name: 'type', description: 'key type enum', enum: AppKeyTypeConst })
  @ApiWalnutOkResponse({
    description:
      'rotate the app key of a type (root only; the previous key row is kept as history)',
    DTO: AppKeyDTOSafe,
  })
  async rotate(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('type', new WalnutAdminPipeParamEnum(AppKeyTypeConst))
    type: AppKeyTypeConstType,
  ) {
    return plainToInstance(AppKeyDTOSafe, await this.appKeyService.rotate(type, ctx.em))
  }
}
