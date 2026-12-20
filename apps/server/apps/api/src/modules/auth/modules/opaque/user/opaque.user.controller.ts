import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Post,
  Req,
  Request,
  UseGuards,
} from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import {
  AUTH_REAUTH_OPERATION,
  AuthAuditService,
  AuthCookieService,
  AuthOpaqueCoreService,
  AuthOpaqueLoginService,
  AuthOpaqueLoginSettingService,
  AuthOpaqueLoginStartSettingService,
  AuthOpaqueLoginThrottle,
  AuthOpaqueReauthSettingService,
  AuthPasswordService,
  AuthSignoutService,
  AuthSuccessDTO,
  OtpSettingService,
  resolveClientTransportFacts,
  shouldExposeRefreshTokenInBody,
  WalnutAdminAuthAuditEvent,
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
  AuthFlow,
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorAuthLog,
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorFunctionalGuard,
  WalnutAdminDecoratorNativePreAuth,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardRequireSensitive,
} from '@walnut-server/guards'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { SysLogAuthSharedService } from '@walnut-server/system'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { OpaqueClientError } from '@walnut/contract/identity'
import { WalnutAdminDecoratorOperateLog } from '@/decorators/walnut/log.operate.decorator'
import {
  OtpDecoratorFunctionalGuard,
  OtpDecoratorSendFunctionalGuard,
  OtpDecoratorThrottle,
} from '../../otp/guard/otp.decorator'
import {
  AuthOpaqueClientErrorDTO,
  AuthOpaqueFinishChangePasswordDTO,
  AuthOpaqueFinishSignInDTO,
  AuthOpaqueFinishSignUpDTO,
  AuthOpaquePasswordStatusDTO,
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
import { AuthOpaqueClientTypeGuard } from '../opaque.client-type.guard'
import { AuthOpaqueUserGuard } from './opaque.user.guard'
import { AuthOpaqueLoginThrottleGuard } from './opaque.user.login-throttle.guard'

@Controller(AuthRoutes.OPAQUE_USER)
@ApiTags('auth/opaque/user')
@UseGuards(AuthOpaqueClientTypeGuard)
export class AuthOpaqueUserController {
  private readonly logger = new Logger(AuthOpaqueUserController.name)

  constructor(
    private readonly authCookieService: AuthCookieService,
    private readonly authOpaqueCoreService: AuthOpaqueCoreService,
    private readonly authPasswordService: AuthPasswordService,
    private readonly signoutService: AuthSignoutService,
    private readonly logAuthSharedService: SysLogAuthSharedService,
    @Optional() private readonly authOpaqueLoginService?: AuthOpaqueLoginService,
    // 再认证（旧口令 / OTP）成功与失败审计；纯单测可不装配。
    @Optional() private readonly authAuditService?: AuthAuditService,
  ) {}

  /**
   * 再认证审计：成功 / 失败都记录（失败 = 旧口令错 / OTP 错，此前只有异常日志）。
   * 只记标识、因子与原因枚举；口令、验证码、票据原文、错误详情都不进事件。
   */
  private emitReauthAudit(
    user: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    outcome: 'success' | 'failure',
    reason: 'opaque-reauth' | 'otp-reauth',
    factor: 'password' | 'otp',
  ) {
    this.authAuditService?.emit({
      type: WalnutAdminAuthAuditEvent.REAUTH_VERIFY,
      outcome,
      userId: user.userId,
      realm: user.realm ?? null,
      clientType: user.ct ?? null,
      deviceId: deviceId === '' ? null : deviceId,
      sessionId: user.sid ?? null,
      reason,
      factor,
      meta: { factor },
    })
  }

  @Post('login/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Start login with userName and loginRequest',
    primitive: 'string',
  })
  @UseGuards(AuthOpaqueLoginThrottleGuard)
  @AuthOpaqueLoginThrottle(AuthOpaqueLoginStartSettingService)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  // K2 登录入口元数据：旧别名只服务 admin realm 的浏览器 / 桌面壳（新客户端走统一端点）。
  @Public({ reason: 'OPAQUE login start: anonymous password handshake entry' })
  @AuthFlow('login')
  @RequireRealm('admin')
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async startLogin(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueStartSignInDTO,
  ) {
    try {
      // 签名适配：user/identity 读腿迁 PG —— 传 ctx.em。
      // 旧别名只服务 admin realm（跨域账号按不可用处理，等时 40103）；新客户端走统一端点。
      return await this.authOpaqueCoreService.startLogin(
        dto.userName,
        dto.start,
        deviceId,
        ctx.em,
        'login',
        { allowedRealms: [Realm.ADMIN] },
      )
    } catch (error) {
      // Record failed auth log and risk
      await this.logAuthSharedService.recordAuth({
        request: req,
        authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
        identifier: dto.userName,
        deviceId,
        success: false,
        errI18nMsg: 'response.40103',
        // handshake 失败不是口令猜测：不能计入 identifier 维度的 15 分钟账号锁定
        countTowardsIdentifierLock: false,
      })
      throw error
    }
  }

  @Post('login/client-error')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    description:
      'Always an error envelope: this endpoint records the client-side OPAQUE failure and always throws 40103 (HTTP 200 with body.code = 40103 and body.data = null, see WalnutAdminExceptionInvalidCredential). The response shell is declared so consumers do not decode a boolean that never arrives.',
    schema: WalnutAdminSwaggerResponseSuccessSchemeData({ type: 'null' }),
  })
  @ApiOperation({
    summary: 'Report a client-side OPAQUE failure (always answers 40103)',
  })
  @Public({ reason: 'OPAQUE client-error report: anonymous diagnostic logging only' })
  // 登录错误上报是登录链的一部分：标 @AuthFlow('login') 让 @RequireClientType 在
  // entry 模式真正执行（Public 但无 AuthFlow 的端点运行期不消费 clientType 白名单）。
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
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
      // 客户端上报错误（MITM/协议失败）不是口令猜测，不计入 identifier 锁定
      countTowardsIdentifierLock: false,
    })

    // Extra warning for potential MITM attack
    if (dto.clientError === OpaqueClientError.SERVER_STATIC_KEY_MISMATCH) {
      this.logger.warn(
        `Possible MITM attack detected for user: ${digestLogIdentifier(dto.userName)}, IP: ${req.realIp}`,
      )
    }

    throw new WalnutAdminExceptionInvalidCredential()
  }

  @Post('login/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish login with userName and finish',
    DTO: AuthSuccessDTO,
  })
  @WalnutAdminDecoratorAuthLog(WalnutAdminConstDecoratorLogAuthType.OPAQUE)
  @UseGuards(AuthOpaqueLoginThrottleGuard, AuthOpaqueUserGuard)
  @AuthOpaqueLoginThrottle(AuthOpaqueLoginSettingService)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  // K2 登录入口元数据：entry 模式下 RealmGuard 在换发 AT/RT 前拒绝错误端。
  // 旧别名只服务 admin realm 的浏览器 / 桌面壳；CAP 按 admin 档位判定。
  @Public({ reason: 'OPAQUE login finish: anonymous login entry (issues AT/RT)' })
  @AuthFlow('login')
  @RequireRealm('admin')
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  async finishLogin(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Request() req: IWalnutAdminExpressRequest,
    @Body() _dto: AuthOpaqueFinishSignInDTO,
  ) {
    // 端上下文只作为传输事实；入口白名单（admin realm 浏览器/桌面壳/管理员 APP）由
    // RealmGuard 在换发 AT/RT 之前执行。
    const clientContext = resolveClientTransportFacts(req)

    // refresh 写腿迁 PG —— 单 em
    const {
      accessToken,
      refreshTokenJti,
      clientType: rowClientType,
      authSessionKey,
    } = await this.authOpaqueCoreService.finishLogin(user, deviceId, ctx.em, clientContext)

    // set refresh token jti to cookie
    this.authCookieService.setRTJtiCookie(req, refreshTokenJti)

    // 是否回 body 只看 **RT 行的 client_type**（服务端签发值，与 OTP / refresh 共用
    // `shouldExposeRefreshTokenInBody`）：浏览器 / 桌面壳一律不回 jti；非浏览器端
    // （miniapp / mobile-app）没有 cookie jar，必须回 body 才能刷新。
    return new AuthSuccessDTO({
      accessToken,
      sessionKey: authSessionKey,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: refreshTokenJti } : {}),
    })
  }

  @Post('register/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'register',
  )
  // register 端点的语义是「已登录用户补挂口令」（handler 读 req.user.userName）。原先挂 JwtFree 让匿名调用解引用 req.user → 未受控 50000；
  // 摘掉 JwtFree 后由全局 JWT 生效：未登录 40101 受控拒绝，登录态行为不变。服务层改为按 req.user.userId upsert password identity ——
  // 不再按 userName 查重抛 DataExists（登录态 userName 必然存在 → 旧实现恒 40001）。
  @ApiWalnutOkResponse({
    description: 'Start register with userName and registrationRequest',
    primitive: 'string',
  })
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async startRegister(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AuthOpaqueStartSignUpDTO,
  ) {
    // 口令材料生成前必须已有再认证证明（旧口令 / 已验证身份的 OTP）。
    // start 只验不消费 —— 客户端算错可以重试同一条证明；finish 才原子消费。
    // 票据绑定当前 AT 的 sid 与 register 操作：同设备另一端 / 改密腿都找不到它。
    await this.authPasswordService.assertReauthTicket(
      user.userId,
      deviceId,
      user.sid ?? '',
      AUTH_REAUTH_OPERATION.REGISTER,
      dto.reauthToken,
    )

    return this.authOpaqueCoreService.startRegister(user.userName, dto.start)
  }

  @Post('register/finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'register',
  )
  // 同 register/start —— 登录态路由（未登录由全局 JWT 层 40101）
  // finish 按 user.userId 补挂/替换 password identity（不建用户、不查重）
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish register with userName and registrationFinish',
    primitive: 'boolean',
  })
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async finishRegister(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueFinishSignUpDTO,
  ) {
    // 消费再认证证明（GETDEL）。没有它 → 40103，不写 identity。
    await this.authPasswordService.consumeReauthTicket(
      user.userId,
      deviceId,
      user.sid ?? '',
      AUTH_REAUTH_OPERATION.REGISTER,
      dto.reauthToken,
    )

    // 签名适配：user/identity 写腿迁 PG —— 传 ctx.em（该端点本就挂了
    // @WalnutTx，接线后注册两腿获得事务原子性）
    const result = await this.authOpaqueCoreService.finishRegister(user.userId, dto.finish, ctx.em)

    // （收口）：register 与 change-password 同语义 —— 口令被替换即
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
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'change',
  )
  @ApiWalnutOkResponse({
    description: 'Start password change with registration request',
    primitive: 'string',
  })
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async changePasswordStart(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AuthOpaqueStartChangePasswordDTO,
  ) {
    // 改密前必须已有再认证证明（旧口令 / 已验证身份的 OTP）；只验不消费。
    await this.authPasswordService.assertReauthTicket(
      user.userId,
      deviceId,
      user.sid ?? '',
      AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
      dto.reauthToken,
    )

    // 按 AT 的 userId 定位，不按 userName —— 改名 / 旧名复用
    // 不能把改密落到另一个账号。
    return this.authOpaqueCoreService.startChangePassword(user.userId, dto.start)
  }

  @Post('change-password/finish')
  @HttpCode(HttpStatus.OK)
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
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.PASSWORD_CHANGE,
    allowChoose: true,
    // Round8：接受同一请求内有效的一次性 reauth ticket 作为 sensitive proof 等价物（OTP-only
    // 无 security 身份 → 二次 step-up 恒 40000；票已绑定 user/device/sid/操作且只消费一次）。
    // 仅本端点显式声明；其他高敏端点仍走 X-Sign-Ticket（40119），不默认放宽。
    reauthOperation: AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
  })
  async changePasswordFinish(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueFinishChangePasswordDTO,
  ) {
    // 消费再认证证明（GETDEL）；无票 / 票已用 / 票据绑定的是别的操作 → 40103。
    // 守卫的 reauth 等价只做 assertReauthTicket（只验不消费），这里是唯一消费点。
    await this.authPasswordService.consumeReauthTicket(
      user.userId,
      deviceId,
      user.sid ?? '',
      AUTH_REAUTH_OPERATION.CHANGE_PASSWORD,
      dto.reauthToken,
    )

    // signout 的 refresh 写腿迁 PG —— 单 em
    await this.signoutService.doSignout(
      user.userId,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      ctx.em,
    )

    return this.authOpaqueCoreService.finishChangePassword(user.userId, dto.finish, ctx.em)
  }

  // ─── 再认证（register / change-password 的前置证明） ───────────────────

  @Post('reauth/start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutAdminGuardMFAFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Start re-auth with the current login password (OPAQUE, no token issued)',
    primitive: 'string',
  })
  @WalnutAdminDecoratorThrottle(AuthOpaqueReauthSettingService)
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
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
  @WalnutAdminGuardMFAFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish re-auth with the current login password; returns a one-time ticket',
    DTO: AuthOpaqueReauthTicketDTO,
  })
  @WalnutAdminDecoratorThrottle(AuthOpaqueReauthSettingService)
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async reauthFinish(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthOpaqueReauthFinishDTO,
  ) {
    try {
      const res = await this.authPasswordService.finishReauth(
        user.userId,
        user.userName,
        dto.finish,
        deviceId,
        user.sid ?? '',
        // 签发时不声明目标操作：兼容旧客户端，首次 register/change-password start 时绑定
        undefined,
        ctx.em,
      )
      this.emitReauthAudit(user, deviceId, 'success', 'opaque-reauth', 'password')
      return res
    } catch (error) {
      this.emitReauthAudit(user, deviceId, 'failure', 'opaque-reauth', 'password')
      throw error
    }
  }

  @Post('reauth/otp/send')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description: 'Send re-auth OTP to the verified login email/phone on file',
    primitive: 'boolean',
  })
  // 只受 OTP 通道自己的 sendEnable 约束（不受 OPAQUE 总开关影响）：
  // OPAQUE 关闭 + OTP-only 登录的用户仍需 reauth 取 MFA_ENROLL 票才能首绑 MFA。
  @OtpDecoratorSendFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async reauthOtpSend(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueReauthOtpSendDTO,
  ) {
    return this.authPasswordService.sendReauthOtp(user.userId, dto.type, req.language)
  }

  @Post('reauth/otp/verify')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description: 'Verify re-auth OTP and return a one-time ticket',
    DTO: AuthOpaqueReauthTicketDTO,
  })
  // 同 send：只认 OTP 通道 authEnable（OPAQUE 总开关关闭时 OTP-only 登录仍可首绑 MFA）
  @OtpDecoratorFunctionalGuard()
  @OtpDecoratorThrottle(OtpSettingService)
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async reauthOtpVerify(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: AuthOpaqueReauthOtpVerifyDTO,
  ) {
    try {
      const res = await this.authPasswordService.verifyReauthOtp(
        user.userId,
        dto.type,
        dto.verifyCode,
        deviceId,
        user.sid ?? '',
        // 同 reauth/finish：操作由后续 start 腿绑定
        undefined,
      )
      this.emitReauthAudit(user, deviceId, 'success', 'otp-reauth', 'otp')
      return res
    } catch (error) {
      this.emitReauthAudit(user, deviceId, 'failure', 'otp-reauth', 'otp')
      throw error
    }
  }

  // ─── 忘记口令（匿名 OTP → OPAQUE 重置） ──────────────────────────────

  @Post('password/forget/send')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'forget',
  )
  @ApiWalnutOkResponse({
    description: 'Send a password reset code (silently skipped for unknown/disabled accounts)',
    primitive: 'boolean',
  })
  @Public({ reason: 'password reset code send: anonymous recovery entry (admin + app accounts)' })
  // 找回口令是 admin 登录链的匿名恢复入口：@AuthFlow('login') 让端白名单在入口执行。
  // 四端均具备 OPAQUE 客户端能力（miniapp 经 WXWebAssembly 适配）。
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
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
  @ApiWalnutOkResponse({
    description: 'Verify reset code and start the OPAQUE password reset handshake',
    DTO: AuthPasswordForgetStartResultDTO,
  })
  @Public({
    reason: 'password reset handshake start: anonymous recovery entry (admin + app accounts)',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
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
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Consume the reset token, write the new password, and revoke every session of the user',
    primitive: 'boolean',
  })
  @Public({
    reason: 'password reset finish: one-time reset token is the credential (admin + app accounts)',
  })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
  @WalnutAdminDecoratorDataScopeSystemChannel()
  async passwordForgetFinish(
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: AuthPasswordForgetFinishDTO,
  ) {
    return this.authPasswordService.finishReset(dto.resetToken, dto.finish, ctx.em)
  }

  /**
   * 当前登录用户口令状态：区分可用 OPAQUE 口令与不可用行（需 OTP 重置）。
   * 双域自助只读；四端均具备 OPAQUE 客户端能力（含 miniapp）。
   */
  @Get('status')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardMFAFree()
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Current user OPAQUE password status (set / usable / resetRequired)',
    DTO: AuthOpaquePasswordStatusDTO,
  })
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async getPasswordStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    const status = await this.authOpaqueLoginService!.getPasswordStatus(user.userId, ctx.em)
    return new AuthOpaquePasswordStatusDTO(status)
  }
}
