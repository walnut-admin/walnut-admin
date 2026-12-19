import type { WalnutTxContext } from '@walnut-server/db'
import type {
  IWalnutAdminAccessTokenPayload,
  IWalnutAdminClientType,
  IWalnutAdminRealm,
} from '@walnut/contract'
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
  RequireRealm,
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
import { ClientType, Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'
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
 * - 不挂 `@HasRole`：root 由 permission guard 短路，普通 admin 的只读授权由 seed 表达。
 */
@Controller(SystemRoutes.AUTH_POLICY)
@ApiTags('system/auth-policy')
@RequireRealm(Realm.ADMIN)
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
  async list(@WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload) {
    const views = await this.policyAdminService.list(user)

    return plainToInstance(AuthClientPolicyDTOListResponse, {
      data: views,
      total: views.length,
    })
  }

  @Get(':realm/:clientType')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.READ)
  @ApiParam({
    name: 'realm',
    enum: Realm,
    required: true,
    description: 'account realm (admin / app)',
  })
  @ApiParam({
    name: 'clientType',
    enum: ClientType,
    required: true,
    description: 'client type (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  @ApiWalnutOkResponse({
    description: 'single (realm, client) policy with effective values and per-field sources',
    DTO: AuthClientPolicyDTOView,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async read(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Param('realm', new WalnutAdminPipeParamEnum(Realm))
    realm: IWalnutAdminRealm,
    @Param('clientType', new WalnutAdminPipeParamEnum(ClientType))
    clientType: IWalnutAdminClientType,
  ) {
    return plainToInstance(
      AuthClientPolicyDTOView,
      await this.policyAdminService.read(realm, clientType, user),
    )
  }

  @Patch(':realm/:clientType')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.UPDATE)
  @WalnutTx()
  @ApiParam({
    name: 'realm',
    enum: Realm,
    required: true,
    description: 'account realm (admin / app)',
  })
  @ApiParam({
    name: 'clientType',
    enum: ClientType,
    required: true,
    description: 'client type (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  @ApiWalnutOkResponse({
    description: 'partially update a (realm, client) policy (null = inherit; upsert when absent)',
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
    @Param('realm', new WalnutAdminPipeParamEnum(Realm))
    realm: IWalnutAdminRealm,
    @Param('clientType', new WalnutAdminPipeParamEnum(ClientType))
    clientType: IWalnutAdminClientType,
    @Body() payload: AuthClientPolicyDTOUpdateRequest,
  ) {
    return plainToInstance(
      AuthClientPolicyDTOView,
      await this.policyAdminService.update(
        realm,
        clientType,
        payload,
        payload.expectedVersion,
        payload.reason,
        user,
        ctx.em,
      ),
    )
  }

  @Patch(':realm/:clientType/status')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.AUTH.POLICY.UPDATE)
  @WalnutTx()
  @ApiParam({
    name: 'realm',
    enum: Realm,
    required: true,
    description: 'account realm (admin / app)',
  })
  @ApiParam({
    name: 'clientType',
    enum: ClientType,
    required: true,
    description: 'client type (admin-web / admin-desktop / miniapp / mobile-app)',
  })
  @ApiWalnutOkResponse({
    description: 'enable / disable a (realm, client) policy',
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
    @Param('realm', new WalnutAdminPipeParamEnum(Realm))
    realm: IWalnutAdminRealm,
    @Param('clientType', new WalnutAdminPipeParamEnum(ClientType))
    clientType: IWalnutAdminClientType,
    @Body() payload: AuthClientPolicyDTOStatusRequest,
  ) {
    return plainToInstance(
      AuthClientPolicyDTOView,
      await this.policyAdminService.updateStatus(
        realm,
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
