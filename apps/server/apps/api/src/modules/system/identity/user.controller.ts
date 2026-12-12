import { Body, Controller } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'

import { WalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'

import type { WalnutTxContext } from '@walnut-server/db'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { WalnutCrudDecorators } from '@walnut-server/crud'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'

import {
  RequireRealm,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardRequireSensitiveForTarget,
} from '@walnut-server/guards'
import { SysUserCrudService } from '@walnut-server/identity'
import {
  Realm,
  SystemPermissions,
  SystemRoutes,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import {
  SysUserDTOCreateRequest,
  SysUserDTOCreateResponse,
  SysUserDTODeleteResponse,
  SysUserDTOListRequest,
  SysUserDTOListResponse,
  SysUserDTOReadResponse,
  SysUserDTOResponse,
  SysUserDTOUpdateRequest,
  SysUserDTOUpdateResponse,
} from '@/modules/system/user/dto/user.dto'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.USER,
  // C2：create/read/update/delete 的响应面 id 恒有 —— 用响应版 DTO 声明
  // （Safe 继续只做请求派生基座，list 过滤面不受影响）
  DTO: SysUserDTOResponse,
  // list 行不是完整 SysUserDTOResponse：controller 返回的 SysUserDTOListResponse 只 pick
  // id/userName/nickName/status/createdAt/updatedAt/roles_count（偏差 2）。
  // 把真实响应类交给 list 装饰器，swagger 行 schema 才与 wire 一致。
  listResponseDTO: SysUserDTOListResponse,
})

/**
 * B7a 迁移（controller 层，B1 模板）：ParamMongoId → uuid 参数装饰器；事务句柄
 * `ctx.dbSession` → `ctx.em`（WalnutTxContext 双引擎上下文，已迁侧取 em）；
 * 响应组装 `.toObject()` 移除（PG 实体即 POJO），统一 plainToInstance(DTO, entity)。
 *
 * create / update 补 @WalnutTx —— 主行 + sys_user_role junction
 * 两腿必须原子（此前 junction 失败会留下「主行已提交、无角色绑定」的脏用户，
 * update 同理可半成功）。对照 role.controller 的写路径形态。
 */
/**
 * 2B：管理端对高角色目标的条件 step-up。
 * - update 只在 `status === false`（禁用）时触发；
 * - delete 恒触发（删除受保护账号与禁用同族）。
 * 非 root 操作者仍由 `DataScopeService.assertTargetUserProtected` 抛 40105。
 */
const ADMIN_SENSITIVE_TARGET_OPTIONS = {
  level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
  type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
} as const

@Controller(SystemRoutes.USER)
@ApiTags('system/user')
@RequireRealm(Realm.ADMIN)
export class SysUserController {
  constructor(
    private readonly userCrudService: SysUserCrudService,
    private readonly authAuditService: AuthAuditService,
  ) {}

  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.CREATE)
  @WalnutAdminDecoratorCreate()
  @WalnutTx()
  async create(@WalnutTxSession() ctx: WalnutTxContext, @Body() payload: SysUserDTOCreateRequest) {
    return plainToInstance(
      SysUserDTOCreateResponse,
      await this.userCrudService.create(payload, ctx.em),
    )
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.READ)
  @WalnutAdminDecoratorRead()
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(SysUserDTOReadResponse, await this.userCrudService.read(id))
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.UPDATE)
  @WalnutAdminDecoratorUpdate()
  @WalnutTx()
  @WalnutAdminGuardRequireSensitiveForTarget({
    ...ADMIN_SENSITIVE_TARGET_OPTIONS,
    onlyWhenDisabling: true,
  })
  async update(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() payload: SysUserDTOUpdateRequest,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    const result = await this.userCrudService.update(id, payload, user.userId, ctx.em)

    // 2B：禁用受保护账号的成功路径审计（普通字段更新不产生 admin_sensitive）。
    // 目标是否受保护由守卫先行判定；这里只在「本次确实是禁用」时留痕。
    if (payload.status === false) {
      this.authAuditService.emit({
        type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
        outcome: 'success',
        actorId: user.userId,
        targetUserId: id,
        reason: 'admin-user-disable',
        meta: { operation: 'user-disable' },
      })
    }

    return plainToInstance(SysUserDTOUpdateResponse, result)
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.DELETE)
  @WalnutAdminDecoratorDelete()
  @WalnutTx()
  @WalnutAdminGuardRequireSensitiveForTarget(ADMIN_SENSITIVE_TARGET_OPTIONS)
  async delete(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    const result = await this.userCrudService.delete(id, user.userId, ctx.em)

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
      outcome: 'success',
      actorId: user.userId,
      targetUserId: id,
      reason: 'admin-user-delete',
      meta: { operation: 'user-delete' },
    })

    return plainToInstance(SysUserDTODeleteResponse, result)
  }

  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.LIST)
  @WalnutAdminDecoratorList()
  @WalnutAdminDecoratorVisitorDeny()
  async list(@Body() payload: SysUserDTOListRequest) {
    return plainToInstance(SysUserDTOListResponse, await this.userCrudService.list(payload))
  }
}
