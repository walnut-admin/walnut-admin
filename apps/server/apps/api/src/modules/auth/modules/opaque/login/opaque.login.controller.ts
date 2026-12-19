import type { IWalnutAdminConstAppSettingAuthOpaqueKeys } from '@walnut-server/const/app/setting'
import type { WalnutTxContext } from '@walnut-server/db'
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthOpaqueLoginService,
  AuthOpaqueLoginSettingService,
  AuthOpaqueLoginStartSettingService,
  AuthOpaqueLoginThrottle,
  AuthSuccessDTO,
  opaqueAuditIdentifier,
  readOpaqueAuditMeta,
  resolveClientTransportFacts,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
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
  WalnutAdminDecoratorDataScopeSystemChannel,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorFunctionalGuard,
  WalnutAdminDecoratorNativePreAuth,
} from '@walnut-server/guards'
import { SysLogAuthSharedService } from '@walnut-server/system'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { OpaqueClientError } from '@walnut/contract/identity'
import {
  AuthOpaqueClientErrorDTO,
  AuthOpaqueFinishSignInDTO,
  AuthOpaqueUnifiedStartLoginDTO,
  AuthOpaqueUnifiedStartLoginResultDTO,
} from '../dto/opaque.dto'
import { AuthOpaqueClientTypeGuard } from '../opaque.client-type.guard'
import { AuthOpaqueLoginThrottleGuard } from '../user/opaque.user.login-throttle.guard'

function errorI18nMsg(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'getResponse' in error) {
    const response = (error as { getResponse: () => unknown }).getResponse()
    if (response !== null && typeof response === 'object' && 'errMsg' in response) {
      const errMsg = (response as { errMsg?: unknown }).errMsg
      if (typeof errMsg === 'string' && errMsg !== '') {
        return errMsg
      }
    }
  }
  return 'response.40103'
}

/**
 * 统一 OPAQUE 登录（admin + app 双域；admin-web / admin-desktop / miniapp / mobile-app）。
 * - `/start`：按 userName / 已验证邮箱 / 已验证手机号解析账号，返回 canonical userName；
 * - `/finish`：用 canonical userName 完成口令证明 → 入口策略 → 签发 AT/RT；
 * - `/client-error`：客户端协议失败上报，恒 40103。
 * miniapp 经 WXWebAssembly 适配具备 OPAQUE 客户端能力（opaqueClient:true），与其它原生端同权。
 * 旧 `/auth/opaque/user/login/*` 保留为 admin-web / admin-desktop 过渡兼容别名。
 */
@Controller(AuthRoutes.OPAQUE_LOGIN)
@ApiTags('auth/opaque/login')
@UseGuards(AuthOpaqueClientTypeGuard)
export class AuthOpaqueLoginController {
  private readonly logger = new Logger(AuthOpaqueLoginController.name)

  constructor(
    private readonly authCookieService: AuthCookieService,
    private readonly authOpaqueLoginService: AuthOpaqueLoginService,
    private readonly logAuthSharedService: SysLogAuthSharedService,
  ) {}

  @Post('start')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'Start unified OPAQUE login with identifier (userName / verified email / verified sms)',
    DTO: AuthOpaqueUnifiedStartLoginResultDTO,
  })
  @UseGuards(AuthOpaqueLoginThrottleGuard)
  @AuthOpaqueLoginThrottle(AuthOpaqueLoginStartSettingService)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  @Public({ reason: 'Unified OPAQUE login start: anonymous password handshake entry' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
  async startLogin(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueUnifiedStartLoginDTO,
  ) {
    try {
      const result = await this.authOpaqueLoginService.startLogin(
        {
          identifier: dto.identifier,
          ...(dto.identifierType === undefined ? {} : { identifierType: dto.identifierType }),
          start: dto.start,
        },
        deviceId,
        ctx.em,
      )
      return new AuthOpaqueUnifiedStartLoginResultDTO(result)
    } catch (error) {
      const meta = readOpaqueAuditMeta(error)
      if (meta?.realm !== undefined) {
        req.user = {
          userId: meta.userId ?? '',
          userName: meta.userName ?? dto.identifier,
          realm: meta.realm,
        } as IWalnutAdminAccessTokenPayload
      }

      await this.logAuthSharedService.recordAuth({
        request: req,
        authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
        identifier: meta?.identifier ?? opaqueAuditIdentifier(dto.identifier),
        deviceId,
        success: false,
        errI18nMsg: errorI18nMsg(error),
        // start 只做 handshake，不计入 identifier 维度账号锁定
        countTowardsIdentifierLock: false,
      })
      throw error
    }
  }

  @Post('finish')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorFunctionalGuard<IWalnutAdminConstAppSettingAuthOpaqueKeys>(
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    'authEnable',
  )
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'Finish unified OPAQUE login with canonical userName and finish',
    DTO: AuthSuccessDTO,
  })
  @UseGuards(AuthOpaqueLoginThrottleGuard)
  @AuthOpaqueLoginThrottle(AuthOpaqueLoginSettingService)
  @WalnutAdminDecoratorDataScopeSystemChannel()
  @Public({ reason: 'Unified OPAQUE login finish: anonymous login entry (issues AT/RT)' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
  async finishLogin(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueFinishSignInDTO,
  ) {
    const clientContext = resolveClientTransportFacts(req)

    try {
      const { tokens, payload } = await this.authOpaqueLoginService.finishLogin(
        { userName: dto.userName, finish: dto.finish },
        deviceId,
        clientContext.clientType,
        req.realIp,
        ctx.em,
        clientContext,
      )

      this.authCookieService.setRTJtiCookie(req, tokens.refreshTokenJti)

      // 审计实际账号 realm / userId / userName（app realm 标识摘要）
      req.user = payload
      await this.logAuthSharedService.recordAuth({
        request: req,
        authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
        identifier: opaqueAuditIdentifier(payload.userName ?? dto.userName, payload.realm),
        deviceId,
        success: true,
      })

      return new AuthSuccessDTO({
        accessToken: tokens.accessToken,
        sessionKey: tokens.authSessionKey,
        sessionExportKey: tokens.sessionExportKey,
        clientType: tokens.clientType,
        ...(shouldExposeRefreshTokenInBody(tokens.clientType)
          ? { refreshToken: tokens.refreshTokenJti }
          : {}),
      })
    } catch (error) {
      const meta = readOpaqueAuditMeta(error)
      if (meta?.realm !== undefined) {
        req.user = {
          userId: meta.userId ?? '',
          userName: meta.userName ?? dto.userName,
          realm: meta.realm,
        } as IWalnutAdminAccessTokenPayload
      }

      const countTowardsIdentifierLock =
        (error as { countTowardsIdentifierLock?: boolean } | null)?.countTowardsIdentifierLock ===
        true

      await this.logAuthSharedService.recordAuth({
        request: req,
        authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
        identifier: meta?.identifier ?? opaqueAuditIdentifier(dto.userName),
        deviceId,
        success: false,
        errI18nMsg: errorI18nMsg(error),
        countTowardsIdentifierLock,
      })

      throw error
    }
  }

  @Post('client-error')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    description:
      'Always an error envelope: records the client-side OPAQUE failure and always throws 40103 (HTTP 200 with body.code = 40103 and body.data = null).',
    schema: WalnutAdminSwaggerResponseSuccessSchemeData({ type: 'null' }),
  })
  @ApiOperation({ summary: 'Report a client-side OPAQUE failure (always answers 40103)' })
  @Public({ reason: 'Unified OPAQUE client-error report: anonymous diagnostic logging only' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  @WalnutAdminDecoratorNativePreAuth()
  async reportClientError(
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: AuthOpaqueClientErrorDTO,
  ) {
    await this.logAuthSharedService.recordAuth({
      request: req,
      authType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
      identifier: opaqueAuditIdentifier(dto.userName),
      deviceId,
      success: false,
      errI18nMsg: `business.auth.opaque.${dto.clientError}`,
      countTowardsIdentifierLock: false,
    })

    if (dto.clientError === OpaqueClientError.SERVER_STATIC_KEY_MISMATCH) {
      this.logger.warn(
        `Possible MITM attack detected for user: ${digestLogIdentifier(dto.userName)}, IP: ${req.realIp}`,
      )
    }

    throw new WalnutAdminExceptionInvalidCredential()
  }
}
