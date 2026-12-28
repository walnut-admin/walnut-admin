import type { WalnutTxContext } from '@walnut-server/db'
import type { IWalnutAdminAccessTokenPayload, IWalnutAdminClientType } from '@walnut/contract'
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch } from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'
import { AuthClientPolicyAdminService } from '@walnut-server/auth'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutAdminDecoratorOperateLog } from '@walnut-server/crud'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireAccess,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardRequireSensitive,
} from '@walnut-server/guards'
import { WalnutAdminPipeParamEnum } from '@walnut-server/pipes'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { ClientType, SystemPermissions, SystemRoutes } from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import {
  AuthClientPolicyDTOListResponse,
  AuthClientPolicyDTOStatusRequest,
  AuthClientPolicyDTOUpdateRequest,
  AuthClientPolicyDTOView,
} from './dto/auth-policy.dto'

/**
 * 端级认证策略管理面（R2 批次 A）。
 *
 * - 权限独立于 `app:setting:update`：`system:auth:policy:{list,read,update}`；
 * - 全部端点 `VisitorDeny`（visitor 的只读后缀白名单会放行 `:list` / `:read`）；
 * - 写端点带 `@WalnutTx()`：service 用 `ctx.em` 写，缓存失效 / 审计走 after-commit；
 * - 不挂 `@HasRole`：super 由 permission guard 短路，普通 admin 的只读授权由 seed 表达。
 */
@Controller(SystemRoutes.AUTH_POLICY)
@ApiTags('system/auth-policy')
@RequireAccess()
export class AuthClientPolicyController {
  constructor(private readonly policyAdminService: AuthClientPolicyAdminService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.LIST)
  @ApiWalnutOkResponse({
    description: 'all client policies with effective values and per-field sources',
    DTO: AuthClientPolicyDTOListResponse,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async list(@WalnutAdminDecoratorUser() _user: IWalnutAdminAccessTokenPayload) {
    const views = await this.policyAdminService.list()

    return plainToInstance(AuthClientPolicyDTOListResponse, {
      data: views,
      total: views.length,
    })
  }

  @Get(':clientType')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.READ)
  @ApiParam({
    name: 'clientType',
    enum: ClientType,
    required: true,
    description: 'client type (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  @ApiWalnutOkResponse({
    description: 'single client policy with effective values and per-field sources',
    DTO: AuthClientPolicyDTOView,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async read(
    @WalnutAdminDecoratorUser() _user: IWalnutAdminAccessTokenPayload,
    @Param('clientType', new WalnutAdminPipeParamEnum(ClientType))
    clientType: IWalnutAdminClientType,
  ) {
    return plainToInstance(AuthClientPolicyDTOView, await this.policyAdminService.read(clientType))
  }

  @Patch(':clientType')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.UPDATE)
  @WalnutTx()
  @ApiParam({
    name: 'clientType',
    enum: ClientType,
    required: true,
    description: 'client type (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  @ApiWalnutOkResponse({
    description: 'partially update a client policy (null = inherit; upsert when absent)',
    DTO: AuthClientPolicyDTOView,
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.AUTH_CLIENT_POLICY,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async update(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('clientType', new WalnutAdminPipeParamEnum(ClientType))
    clientType: IWalnutAdminClientType,
    @Body() payload: AuthClientPolicyDTOUpdateRequest,
  ) {
    return plainToInstance(
      AuthClientPolicyDTOView,
      await this.policyAdminService.update(
        clientType,
        payload,
        payload.expectedVersion,
        payload.reason,
        user,
        ctx.em,
      ),
    )
  }

  @Patch(':clientType/status')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.UPDATE)
  @WalnutTx()
  @ApiParam({
    name: 'clientType',
    enum: ClientType,
    required: true,
    description: 'client type (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  @ApiWalnutOkResponse({
    description: 'enable / disable a client policy',
    DTO: AuthClientPolicyDTOView,
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.AUTH_CLIENT_POLICY,
    action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async updateStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Param('clientType', new WalnutAdminPipeParamEnum(ClientType))
    clientType: IWalnutAdminClientType,
    @Body() payload: AuthClientPolicyDTOStatusRequest,
  ) {
    return plainToInstance(
      AuthClientPolicyDTOView,
      await this.policyAdminService.updateStatus(
        clientType,
        payload.status,
        payload.expectedVersion,
        payload.reason,
        user,
        ctx.em,
      ),
    )
  }
}
