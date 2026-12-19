import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Post,
  Req,
} from '@nestjs/common'
import { ApiParam, ApiTags } from '@nestjs/swagger'
import { AppMonitorUserService } from '@walnut-server/app-domain'

import {
  AuthClientPolicyService,
  AuthPolicyService,
  AuthSessionService,
  validateAccessPayload,
} from '@walnut-server/auth'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { getWalnutAdminDeviceIdWithSource } from '@walnut-server/cookie'
import { WalnutAdminDecoratorOperateLog, WalnutCrudDecorators } from '@walnut-server/crud'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'

import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardRequireSensitive,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthMetricsService } from '@walnut-server/observability'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { AppTokenService } from '@walnut-server/token'
import { AppPermissions, AppRoutes, ClientType, Realm } from '@walnut/contract'
import { RequestHeaders } from '@walnut/contract/http'
import { plainToInstance } from 'class-transformer'
import {
  AppMonitorUserDTOListRequest,
  AppMonitorUserDTOListResponse,
  AppMonitorUserDTOReadResponse,
  AppMonitorUserDTOResponse,
  AppMonitorUserDTOUpdateState,
} from './dto/user.dto'

const { WalnutAdminDecoratorList, WalnutAdminDecoratorRead } = WalnutCrudDecorators({
  title: WalnutAdminConstDecoratorLogOperateTitle.APP_MONITOR_USER,
  // C2：read 的响应面 id 恒有 —— 用响应版 DTO 声明（AppMonitorUserDTO 继续只做派生基座）
  DTO: AppMonitorUserDTOResponse,
  // list 行是 RealPartialType(AppMonitorUserDTO)：字段集一致、全部可选 + 主键 id 必填（收尾）。
  listResponseDTO: AppMonitorUserDTOListResponse,
})

/**
 * B6 迁移（controller 层，B1 同款）：路由参数 ParamMongoId → uuid 参数装饰器；事务
 * 句柄 `ctx.dbSession` → `ctx.em`；`.toObject()` 移除，出参统一 plainToInstance。
 * forceQuit 的 refresh revoke 写腿仍在 Mongo（B7），同一事务里 em + dbSession 并传。
 */
@Controller(AppRoutes.MONITOR_USER)
@ApiTags('app/monitor/user')
export class AppMonitorUserController {
  constructor(
    private readonly monitorUserService: AppMonitorUserService,
    private readonly tokenService: AppTokenService,
    // 心跳的「已登录」声明必须与全局 JWT 守卫同口径：会话存在 / 绝对上限 / av。
    // 只验签会把 signout / kick / 改密后已撤销的 AT 当成有效身份。
    private readonly authSessionService: AuthSessionService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly authPolicyService: AuthPolicyService,
    // R3-B0：匿名心跳里携带的 AT 若被 4012x 拒绝，按 HTTP scope 计数
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  private readonly logger = new Logger(AppMonitorUserController.name)

  /**
   * F-47（安全纵深）：`POST state` 的 `userId` 是**客户端自报的身份声明**，而该端点 Sign / JWT / CAP / Device 四个守卫全 Free（匿名心跳必须可用）——旧实现直接把它写进 `app_monitor_user.user_id`，等于任何人都能把任意用户 ID 挂到自己的监控行上：在线列表会把受害者显示成在线、`sys_user_device` 会被写成「受害者 + 攻击者设备」、`auth=false` 心跳还能反向清掉别人的关联。
   * 现在的口径：**只有携带通过完整 AT 校验的身份时才采信 userId**，否则忽略该字段（心跳照常更新 focus / left / currentRouter，只是不关联用户）。
   * 「完整 AT 校验」= `validateAccessPayload`（HTTP / WS 同一份内核）：验签 + 过期之后还要会话键存在、绝对上限、av / 实时快照。只做「验签 + 过期」会让撤销后的旧 AT 继续把 userId 挂到心跳行上（撤销不是绝对语义）。
   * 注意：`auth` 字段仍是客户端自报（本轮不动）—— 它只影响列表上的「已登录」标记，不参与任何数据关联；真正的用户关联只看 userId。
   */
  private async resolveVerifiedUserId(req: IWalnutAdminExpressRequest) {
    const authorization = req.headers?.[RequestHeaders.AUTHORIZATION.toLowerCase()] as
      | string
      | undefined

    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
      return null
    }

    const token = authorization.slice('Bearer '.length).trim()

    if (token === '') {
      return null
    }

    const payload = await this.tokenService.verifyAccessToken(token)

    if (payload === null) {
      return null
    }

    // 验签通过只说明签名与过期成立；会话撤销 / 绝对上限 / av 落后必须继续按
    // 全局守卫同口径拒绝（40101 / 40120 / 40123 直接冒泡，不再降级成匿名心跳）。
    // 设备来源一并交给内核：浏览器 AT + 裸 header 不得通过。
    const validated = await validateAccessPayload(payload, getWalnutAdminDeviceIdWithSource(req), {
      authSessionService: this.authSessionService,
      cacheAuthzService: this.cacheAuthzService,
      clientPolicyService: this.clientPolicyService,
      authPolicyService: this.authPolicyService,
      logger: this.logger,
      metrics: this.authMetrics,
      scope: 'http',
    })

    return validated.userId
  }

  // 全站在线用户含 IP / 国家 / OS / 浏览器 / 当前路由，属隐私面：visitor 显式拒绝。
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.USER.LIST)
  @WalnutAdminDecoratorList()
  @WalnutAdminDecoratorVisitorDeny()
  @RequireRealm(Realm.ADMIN)
  async list(@Body() payload: AppMonitorUserDTOListRequest) {
    return plainToInstance(
      AppMonitorUserDTOListResponse,
      await this.monitorUserService.list(payload),
    )
  }

  // 在线会话详情同属隐私面（visitor 的 `:read` 白名单不覆盖）。
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.USER.READ)
  @WalnutAdminDecoratorRead()
  @WalnutAdminDecoratorVisitorDeny()
  @RequireRealm(Realm.ADMIN)
  async read(@WalnutAdminDecoratorParamUuid() id: string) {
    return plainToInstance(AppMonitorUserDTOReadResponse, await this.monitorUserService.read(id))
  }

  @Delete('force-quit/:id')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(AppPermissions.MONITOR.USER.FORCE_QUIT)
  @WalnutTx()
  @ApiParam({ name: 'id', type: String, required: true, description: 'monitor row id (uuid)' })
  @ApiWalnutOkResponse({
    description: 'force quit the monitored session (admin kick; revokes the device refresh token)',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.APP_MONITOR_USER,
    action: WalnutAdminConstDecoratorLogOperateAction.DELETE,
    operateType: WalnutAdminConstDecoratorLogOperateType.APP_MONITOR_USER_FORCE_QUIT,
  })
  @RequireRealm(Realm.ADMIN)
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ADMIN_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.USER_ADMIN_MANAGE,
    allowChoose: true,
  })
  async forceQuit(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid() id: string,
  ) {
    // B7b 归一：signout 的 refresh 写腿迁 PG —— 单 em
    // 操作者 userId 进入 ADMIN_KICK 审计（actorId），审计可见「谁踢的」
    return this.monitorUserService.forceQuitByMonitorId(id, ctx.em, user.userId)
  }

  @Post('state')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'report / update the online state of the current device (anonymous heartbeat)',
    primitive: 'boolean',
  })
  @Public({
    reason: 'anonymous online-state heartbeat; userId only honored when a full AT validates',
  })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async monitor(
    // **行键**就是它 —— 服务端从签名 Cookie 解析出的设备身份。
    // 请求体里的 deviceId 已被 DTO 白名单摘除（带上来即 40099），visitorId 只作设备画像（可同指纹多设备）。
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() data: AppMonitorUserDTOUpdateState,
  ) {
    // F-47：userId 只认「验签通过的 AT」，请求体里的 userId 一律被这里覆盖 ——
    // 无 AT（匿名心跳）时落 null，service 的 nil 过滤会把它丢掉（auth=false 的显式
    // 清零分支仍照旧生效：登出后 user_id 清空）。
    const userId = await this.resolveVerifiedUserId(req)

    // 显式映射请求面字段（类实例展开会丢原型）：userId 只认验签 AT 的解析结果，
    // 请求体里的同名值在这里被彻底丢弃。
    return this.monitorUserService.updateState(
      deviceId,
      {
        auth: data.auth,
        focus: data.focus,
        left: data.left,
        currentRouter: data.currentRouter,
        visitorId: data.visitorId,
        userId,
      },
      ctx.em,
    )
  }
}
