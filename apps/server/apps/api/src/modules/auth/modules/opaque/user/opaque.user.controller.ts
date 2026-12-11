import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  Request,
  UseGuards,
} from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import {
  assertEndpointClientAllowed,
  AuthCookieService,
  AuthOpaqueCoreService,
  AuthOpaqueReauthSettingService,
  AuthPasswordService,
  AuthSignoutService,
  AuthSuccessDTO,
  OtpSettingService,
  resolveClientContext,
  WalnutAdminGuardJwtFree,
} from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { IWalnutAdminConstAppSettingAuthOpaqueKeys } from '@walnut-server/const/app/setting'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateTitle,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import {
  ApiWalnutOkResponse,
  WalnutAdminSwaggerResponseSuccessSchemeData,
} from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminDecoratorAuthLog,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorFunctionalGuard,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { SysLogAuthSharedService } from '@walnut-server/system'
import { AuthRoutes, ClientType, MePermissions } from '@walnut/contract'
import { OpaqueClientError } from '@walnut/contract/identity'
import { WalnutAdminDecoratorOperateLog } from '@/decorators/walnut/log.operate.decorator'
import {
  OtpDecoratorSendFunctionalGuard,
  OtpDecoratorThrottle,
} from '../../otp/guard/otp.decorator'
import {
  AuthOpaqueClientErrorDTO,
  AuthOpaqueFinishChangePasswordDTO,
  AuthOpaqueFinishSignInDTO,
  AuthOpaqueFinishSignUpDTO,
  AuthOpaqueReauthFinishDTO,
  AuthOpaqueReauthOtpSendDTO,
  AuthOpaqueReauthOtpVerifyDTO,
  AuthOpaqueReauthStartDTO,
  AuthOpaqueReauthTicketDTO,
  AuthOpaqueStartChangePasswordDTO,
  AuthOpaqueStartSignInDTO,
  AuthOpaqueStartSignUpDTO,
  AuthPasswordForgetFinishDTO,
  AuthPasswordForgetSendDTO,
  AuthPasswordForgetStartDTO,
  AuthPasswordForgetStartResultDTO,
} from '../dto/opaque.dto'
import { AuthOpaqueUserGuard } from './opaque.user.guard'

@Controller(AuthRoutes.OPAQUE_USER)
@ApiTags('auth/opaque/user')
export class AuthOpaqueUserController {
  private readonly logger = new Logger(AuthOpaqueUserController.name)

  constructor(
    private readonly authCookieService: AuthCookieService,
    private readonly authOpaqueCoreService: AuthOpaqueCoreService,
    private readonly authPasswordService: AuthPasswordService,
    private readonly signoutService: AuthSignoutService,
    private readonly logAuthSharedService: SysLogAuthSharedService,
  ) {}

  @Post('login/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutAdminGuardJwtFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Start login with userName and loginRequest',
    primitive: 'string',
  })
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async startLogin(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueStartSignInDTO,
  ) {
    try {
      // B7a 签名适配：user/identity 读腿迁 PG —— 传 ctx.em
      return await this.authOpaqueCoreService.startLogin(dto.userName, dto.start, deviceId, ctx.em)
    } catch (error) {
      // Record failed auth log and risk
      await this.logAuthSharedService.recordAuth({
        request: req,
        authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
        identifier: dto.userName,
        deviceId,
        success: false,
        errI18nMsg: 'response.40103',
      })
      throw error
    }
  }

  @Post('login/client-error')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardJwtFree()
  // DOC-20（F-18 收尾）：handler 末行恒抛 WalnutAdminExceptionInvalidCredential —— 成功路径
  // 根本不存在，原先声明的 primitive boolean 与真实返回（错误壳）不符。按错误语义声明。
  @ApiOkResponse({
    description:
      'Always an error envelope: this endpoint records the client-side OPAQUE failure and always throws 40103 (HTTP 200 with body.code = 40103 and body.data = null, see WalnutAdminExceptionInvalidCredential). The response shell is declared so consumers do not decode a boolean that never arrives.',
    schema: WalnutAdminSwaggerResponseSuccessSchemeData({ type: 'null' }),
  })
  // 4A：13 个缺 summary 的 op 之一。
  @ApiOperation({
    summary: 'Report a client-side OPAQUE failure (always answers 40103)',
  })
  async reportClientError(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueClientErrorDTO,
  ) {
    await this.logAuthSharedService.recordAuth({
      request: req,
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: dto.userName,
      deviceId,
      success: false,
      errI18nMsg: `business.auth.opaque.${dto.clientError}`,
    })

    // Extra warning for potential MITM attack
    if (dto.clientError === OpaqueClientError.SERVER_STATIC_KEY_MISMATCH) {
      this.logger.warn(`Possible MITM attack detected for user: ${dto.userName}, IP: ${req.realIp}`)
    }

    throw new WalnutAdminExceptionInvalidCredential()
  }

  @Post('login/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutAdminGuardJwtFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish login with userName and finish',
    DTO: AuthSuccessDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.OPAQUE)
  @UseGuards(AuthOpaqueUserGuard)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async finishLogin(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
    @Body() _dto: AuthOpaqueFinishSignInDTO,
  ) {
    // P1-2：口令登录只允许 admin realm 的浏览器 / 桌面壳；端上下文进策略与会话记录
    const clientContext = resolveClientContext(req)
    assertEndpointClientAllowed(clientContext, [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP])

    // B7b 归一：refresh 写腿迁 PG —— 单 em
    const { accessToken, refreshTokenJti, authSessionKey } =
      await this.authOpaqueCoreService.finishLogin(user, deviceId, ctx.em, clientContext)

    // set refresh token jti to cookie
    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    return new AuthSuccessDTO({ accessToken, sessionKey: authSessionKey })
  }

  @Post('register/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'register',
  )
  // P1-3 修复（2026-10-28）：register 端点的语义是「已登录用户补挂口令」（handler 读
  // req.user.userName）。原先挂 JwtFree 让匿名调用解引用 req.user → 未受控 50000；
  // 摘掉 JwtFree 后由全局 JWT 生效：未登录 40101 受控拒绝，登录态行为不变。
  // P1-14（2026-10-28）：服务层改为按 req.user.userId upsert password identity ——
  // 不再按 userName 查重抛 DataExists（登录态 userName 必然存在 → 旧实现恒 40001）。
  @ApiWalnutOkResponse({
    description: 'Start register with userName and registrationRequest',
    primitive: 'string',
  })
  async startRegister(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AuthOpaqueStartSignUpDTO,
  ) {
    // P1-9：口令材料生成前必须已有再认证证明（旧口令 / 已验证身份的 OTP）。
    // start 只验不消费 —— 客户端算错可以重试同一条证明；finish 才原子消费。
    await this.authPasswordService.assertReauthTicket(user.userId, deviceId, dto.reauthToken)

    return this.authOpaqueCoreService.startRegister(user.userName, dto.start)
  }

  @Post('register/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'register',
  )
  // P1-3：同 register/start —— 登录态路由（未登录由全局 JWT 层 40101）
  // P1-14：finish 按 user.userId 补挂/替换 password identity（不建用户、不查重）
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish register with userName and registrationFinish',
    primitive: 'boolean',
  })
  async finishRegister(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueFinishSignUpDTO,
  ) {
    // P1-9：消费再认证证明（GETDEL）。没有它 → 40103，不写 identity。
    await this.authPasswordService.consumeReauthTicket(user.userId, deviceId, dto.reauthToken)

    // B7a 签名适配：user/identity 写腿迁 PG —— 传 ctx.em（该端点本就挂了
    // @WalnutTx，接线后注册两腿获得事务原子性）
    const result = await this.authOpaqueCoreService.finishRegister(user.userId, dto.finish, ctx.em)

    // P1-9（AUTHZ-09 收口）：register 与 change-password 同语义 —— 口令被替换即
    // 全端下线（撤 RT + 清会话键）并 INCR authzVersion，杜绝「旧会话继续留着」。
    await this.signoutService.doSignout(
      user.userId,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      ctx.em,
    )

    return result
  }

  @Post('change-password/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'change',
  )
  @ApiWalnutOkResponse({
    description: 'Start password change with registration request',
    primitive: 'string',
  })
  async changePasswordStart(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AuthOpaqueStartChangePasswordDTO,
  ) {
    // P1-9：改密前必须已有再认证证明（旧口令 / 已验证身份的 OTP）；只验不消费。
    await this.authPasswordService.assertReauthTicket(user.userId, deviceId, dto.reauthToken)

    // P1（架构复审）：按 AT 的 userId 定位，不按 userName —— 改名 / 旧名复用
    // 不能把改密落到另一个账号。
    return this.authOpaqueCoreService.startChangePassword(user.userId, dto.start)
  }

  @Post('change-password/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'change',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish password change with new registration record',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorOperateLog({
    title: WalnutAdminConstDecoratorLogOperateTitle.AUTH_OPAQUE,
    action: WalnutAdminConstDecoratorLogOperateAction.AUTH,
    operateType: WalnutAdminConstDecoratorLogOperateType.AUTH_OPAQUE_CHANGE_PASSWORD,
  })
  async changePasswordFinish(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueFinishChangePasswordDTO,
  ) {
    // P1-9：消费再认证证明（GETDEL）；无票 / 票已用 → 40103。
    await this.authPasswordService.consumeReauthTicket(user.userId, deviceId, dto.reauthToken)

    // B7b 归一：signout 的 refresh 写腿迁 PG —— 单 em
    await this.signoutService.doSignout(
      user.userId,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      ctx.em,
    )

    return this.authOpaqueCoreService.finishChangePassword(user.userId, dto.finish, ctx.em)
  }

  // ─── P1-9 再认证（register / change-password 的前置证明） ───────────────────

  @Post('reauth/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Start re-auth with the current login password (OPAQUE, no token issued)',
    primitive: 'string',
  })
  @WalnutAdminDecoratorThrottle(AuthOpaqueReauthSettingService)
  async reauthStart(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueReauthStartDTO,
  ) {
    // scope='reauth'：与登录 / 锁屏解锁分命名空间，不签发 token、不建会话
    return this.authPasswordService.startReauth(user.userName, dto.start, deviceId, ctx.em)
  }

  @Post('reauth/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish re-auth with the current login password; returns a one-time ticket',
    DTO: AuthOpaqueReauthTicketDTO,
  })
  @WalnutAdminDecoratorThrottle(AuthOpaqueReauthSettingService)
  async reauthFinish(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueReauthFinishDTO,
  ) {
    return this.authPasswordService.finishReauth(
      user.userId,
      user.userName,
      dto.finish,
      deviceId,
      ctx.em,
    )
  }

  @Post('reauth/otp/send')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @ApiWalnutOkResponse({
    description: 'Send re-auth OTP to the verified login email/phone on file',
    primitive: 'boolean',
  })
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  async reauthOtpSend(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueReauthOtpSendDTO,
  ) {
    return this.authPasswordService.sendReauthOtp(user.userId, dto.type, req.language)
  }

  @Post('reauth/otp/verify')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @ApiWalnutOkResponse({
    description: 'Verify re-auth OTP and return a one-time ticket',
    DTO: AuthOpaqueReauthTicketDTO,
  })
  @OtpDecoratorThrottle(OtpSettingService)
  async reauthOtpVerify(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AuthOpaqueReauthOtpVerifyDTO,
  ) {
    return this.authPasswordService.verifyReauthOtp(user.userId, dto.type, dto.verifyCode, deviceId)
  }

  // ─── P1-9 忘记口令（匿名 OTP → OPAQUE 重置） ──────────────────────────────

  @Post('password/forget/send')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'forget',
  )
  @WalnutAdminGuardJwtFree()
  @ApiWalnutOkResponse({
    description: 'Send a password reset code (silently skipped for unknown/disabled accounts)',
    primitive: 'boolean',
  })
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async passwordForgetSend(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthPasswordForgetSendDTO,
  ) {
    // 匿名登录前置：发送前校验账号存在/状态（服务内静默处理，不暴露账号是否存在）
    return this.authPasswordService.sendResetCode(dto.type, dto.identifier, req.language)
  }

  @Post('password/forget/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'forget',
  )
  @WalnutAdminGuardJwtFree()
  @ApiWalnutOkResponse({
    description: 'Verify reset code and start the OPAQUE password reset handshake',
    DTO: AuthPasswordForgetStartResultDTO,
  })
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async passwordForgetStart(@Body() dto: AuthPasswordForgetStartDTO) {
    return this.authPasswordService.startReset(dto.type, dto.identifier, dto.verifyCode, dto.start)
  }

  @Post('password/forget/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'forget',
  )
  @WalnutAdminGuardJwtFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Consume the reset token, write the new password, and revoke every session of the user',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async passwordForgetFinish(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthPasswordForgetFinishDTO,
  ) {
    return this.authPasswordService.finishReset(dto.resetToken, dto.finish, ctx.em)
  }
}
