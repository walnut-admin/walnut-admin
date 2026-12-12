import type { WalnutTxContext } from '@walnut-server/db'
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  assertEndpointClientAllowed,
  resolveClientContext,
  WechatAuthService,
  WechatSettingService,
} from '@walnut-server/auth'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import {
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorAuthLog,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import {
  AuthWechatBindDTO,
  AuthWechatLoginDTO,
  AuthWechatLoginResponseDTO,
  AuthWechatPhoneChangeDTO,
  AuthWechatPhoneDTO,
  AuthWechatStatusResponseDTO,
  AuthWechatUnbindDTO,
} from './dto/wechat.dto'

/**
 * 小程序微信登录 / 绑定（app realm）。
 *
 * Guard 边界（计划 §3.1）：
 * - `/login`、`/phone`：JwtFree + SignFree + CapFree（登录前没有 AT / cookie / CAP）；
 * - `/bind`、`/unbind`、`/phone/change`：JWT + Device + Sign(miniapp)；**不 SignFree**；
 * - `/status`：JWT + Device + Sign(miniapp)；
 * - 全部挂动态限流（`WechatSettingService`）与 `@WalnutTx()`（写端点）；
 * - controller 级数据权限系统通道：登录链在 ALS 之前读写 `sys_user`，必须显式声明。
 */
@Controller(AuthRoutes.WECHAT)
@ApiTags('auth/wechat')
@WalnutAdminDecoratorDataScopeSystemChannel()
// K3.5：整个 controller 只服务 app realm 的小程序端（登录链与自助绑定同一条白名单）。
@RequireRealm(Realm.APP)
@RequireClientType(ClientType.MINIAPP)
export class WechatController {
  constructor(private readonly wechatAuthService: WechatAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'WeChat miniapp login: bound openid gets AT/RT/signKey; unbound gets phone_required + bindTicket (40131/40132/40133/40136/40104/42901/50302)',
    DTO: AuthWechatLoginResponseDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.WECHAT)
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  // K2 登录入口元数据：微信通道只服务 app realm 的小程序端。
  @Public({ reason: 'WeChat miniapp login: anonymous app-realm entry (openid code exchange)' })
  @AuthFlow('login')
  @RequireRealm('app')
  @RequireClientType(ClientType.MINIAPP)
  async login(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: AuthWechatLoginDTO,
  ) {
    // 审计 identifier 不写 openid / 手机号（PII 与凭据都不落审计原文）
    req.identifier = 'wechat-miniapp'
    const clientContext = resolveClientContext(req)
    assertEndpointClientAllowed(clientContext, [ClientType.MINIAPP])

    const result = await this.wechatAuthService.login(payload.code, deviceId, clientContext, ctx.em)
    return new AuthWechatLoginResponseDTO(result)
  }

  @Post('phone')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'WeChat miniapp phone login/bind: phone quick-verify code + bindTicket/loginCode -> AT/RT/signKey (40131/40133/40134/40135/40136/40108/40104/42901/50302)',
    DTO: AuthWechatLoginResponseDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.WECHAT)
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  // K2 登录入口元数据（与 /login 同一条白名单）：手机号 quick-verify 也是 app 登录入口。
  @Public({ reason: 'WeChat phone login: anonymous app-realm entry (phone quick-verify)' })
  @AuthFlow('login')
  @RequireRealm('app')
  @RequireClientType(ClientType.MINIAPP)
  async phone(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: AuthWechatPhoneDTO,
  ) {
    req.identifier = 'wechat-miniapp'
    const clientContext = resolveClientContext(req)
    assertEndpointClientAllowed(clientContext, [ClientType.MINIAPP])

    const result = await this.wechatAuthService.phoneLogin(
      {
        phoneCode: payload.phoneCode,
        ...(payload.bindTicket === undefined ? {} : { bindTicket: payload.bindTicket }),
        ...(payload.loginCode === undefined ? {} : { loginCode: payload.loginCode }),
      },
      deviceId,
      clientContext,
      ctx.em,
    )
    return new AuthWechatLoginResponseDTO(result)
  }

  @Post('bind')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Bind a WeChat openid to the current app user (step-up: current phone quick-verify); 40131/40133/40134/40104',
    DTO: AuthWechatStatusResponseDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.WECHAT)
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async bind(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: AuthWechatBindDTO,
  ) {
    req.identifier = 'wechat-miniapp'
    // 入口白名单：绑定 / 解绑只服务小程序端（服务层另有 app realm 校验）
    assertEndpointClientAllowed(resolveClientContext(req), [ClientType.MINIAPP])

    const status = await this.wechatAuthService.bind(
      user.userId,
      { loginCode: payload.loginCode, phoneCode: payload.phoneCode },
      deviceId,
      ctx.em,
    )
    return new AuthWechatStatusResponseDTO(status)
  }

  @Post('unbind')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Unbind all WeChat openids of the current user (step-up: current phone quick-verify) and revoke all sessions; 40131/40133/40134/40104',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.WECHAT)
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async unbind(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: AuthWechatUnbindDTO,
  ) {
    req.identifier = 'wechat-miniapp'
    assertEndpointClientAllowed(resolveClientContext(req), [ClientType.MINIAPP])

    return this.wechatAuthService.unbind(user.userId, payload.phoneCode, deviceId, ctx.em)
  }

  @Post('phone/change')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Change the app user phone (new phone quick-verify + bound loginCode/old phone code); revokes all sessions and issues new AT/RT/signKey; 40131/40133/40134/40108/40104',
    DTO: AuthWechatLoginResponseDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.WECHAT)
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async changePhone(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: AuthWechatPhoneChangeDTO,
  ) {
    req.identifier = 'wechat-miniapp'
    const clientContext = resolveClientContext(req)
    assertEndpointClientAllowed(clientContext, [ClientType.MINIAPP])

    const result = await this.wechatAuthService.changePhone(
      user.userId,
      {
        newPhoneCode: payload.newPhoneCode,
        ...(payload.loginCode === undefined ? {} : { loginCode: payload.loginCode }),
        ...(payload.oldPhoneCode === undefined ? {} : { oldPhoneCode: payload.oldPhoneCode }),
      },
      deviceId,
      clientContext,
      ctx.em,
    )
    return new AuthWechatLoginResponseDTO(result)
  }

  @Get('status')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Current app user WeChat binding status (masked openid/phone; 40101)',
    DTO: AuthWechatStatusResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(WechatSettingService)
  async status(@WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload) {
    return new AuthWechatStatusResponseDTO(await this.wechatAuthService.getStatus(user.userId))
  }
}
