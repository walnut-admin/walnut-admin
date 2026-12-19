import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthAuditService,
  AuthCookieService,
  AuthRefreshEntryGuard,
  AuthTokenRotationDTO,
  shouldExposeRefreshTokenInBody,
  WalnutAdminAuthAuditEvent,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { WalnutAdminDecoratorParamUuid } from '@walnut-server/decorators/params'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminDecoratorVisitorDeny,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardRequireSensitive,
} from '@walnut-server/guards'
import {
  SysUserMfaWebauthnAuthenticateOptionsDTO,
  SysUserMfaWebauthnAuthenticateVerifyDTO,
  SysUserMfaWebauthnCredentialDTO,
  SysUserMfaWebauthnListDTO,
  SysUserMfaWebauthnRegisterOptionsDTO,
  SysUserMfaWebauthnRegisterResponseDTO,
  SysUserMfaWebauthnRegisterVerifyDTO,
  SysUserMfaWebauthnService,
} from '@walnut-server/identity'
import { AuthMetricsService } from '@walnut-server/observability'
import {
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
} from '@walnut-server/security'
import { ClientType, Realm, SystemRoutes } from '@walnut/contract'

@Controller(SystemRoutes.USER_MFA_WEBAUTHN)
@ApiTags('system/user/mfa/webauthn')
// 双域自助：admin / app 账号均可管理自己的 WebAuthn 凭据（app MFA 策略行开启时使用）；
// 端点只按 token userId 限定自身，不承载管理面操作。
@RequireRealm(Realm.ADMIN, Realm.APP)
@RequireClientType(
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
)
@WalnutAdminGuardMFAFree()
@WalnutAdminGuardLockFree()
export class SysUserMfaWebauthnController {
  constructor(
    private readonly userMfaWebauthnService: SysUserMfaWebauthnService,
    private readonly authCookieService: AuthCookieService,
    private readonly authAuditService: AuthAuditService,
    // @Optional：纯单测只构造前三个参数，不装观测模块时静默跳过。
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  @Get('list')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'list current user WebAuthn credentials (metadata only, no public key)',
    DTO: SysUserMfaWebauthnListDTO,
  })
  async listCredentials(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    const items = await this.userMfaWebauthnService.listCredentials(
      user.userId,
      deviceId,
      user.sid ?? '',
      ctx.em,
    )

    return new SysUserMfaWebauthnListDTO({
      items: items.map((item) => new SysUserMfaWebauthnCredentialDTO(item)),
    })
  }

  @Delete('unbind/:id')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description:
      'unbind one own WebAuthn credential (requires existing-factor proof when MFA is configured)',
    primitive: 'boolean',
  })
  @WalnutAdminGuardRequireSensitive({
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    type: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    allowChoose: true,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async unbindCredential(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @WalnutAdminDecoratorParamUuid('id') id: string,
  ) {
    await this.userMfaWebauthnService.unbindCredential(
      user.userId,
      deviceId,
      user.sid ?? '',
      id,
      ctx.em,
    )

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_CREDENTIAL_UNBIND,
      outcome: 'success',
      userId: user.userId,
      deviceId,
      sessionId: user.sid ?? null,
      reason: 'webauthn',
      meta: { factor: 'webauthn', credentialRowId: id },
    })

    return true
  }

  @Post('register/options')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'generate WebAuthn registration options',
    DTO: SysUserMfaWebauthnRegisterResponseDTO,
  })
  @WalnutAdminDecoratorVisitorDeny()
  async generateRegistrationOptions(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: SysUserMfaWebauthnRegisterOptionsDTO,
  ) {
    const res = await this.userMfaWebauthnService.generateRegistrationOptions(
      user.userId,
      deviceId,
      user.userName,
      dto.name,
      // 首绑/换绑必须携带 MFA_ENROLL 再认证 ticket（缺失/无效 ⇒ 40103）
      { reauthToken: dto?.reauthToken ?? '', sessionId: user.sid ?? '' },
    )
    return new SysUserMfaWebauthnRegisterResponseDTO(res)
  }

  @Post('register/verify')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'verify and save WebAuthn registration',
    primitive: 'boolean',
  })
  @WalnutAdminDecoratorVisitorDeny()
  async verifyAndSaveRegistration(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: SysUserMfaWebauthnRegisterVerifyDTO,
  ) {
    const res = await this.userMfaWebauthnService.verifyAndSaveRegistration(
      user.userId,
      deviceId,
      dto.name,
      dto.response,
      // finish 腿原子消费 MFA_ENROLL 票
      { reauthToken: dto?.reauthToken ?? '', sessionId: user.sid ?? '' },
    )

    // 纯 WebAuthn 绑定此前只有 options/verify 成功码与 DB 行、无专用审计；补增量事件。
    // 只记因子与标识，不记录 credential id / 公钥 / 认证器数据。
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.MFA_CREDENTIAL_BIND,
      outcome: 'success',
      userId: user.userId,
      realm: user.realm ?? null,
      clientType: user.ct ?? null,
      deviceId: deviceId === '' ? null : deviceId,
      sessionId: user.sid ?? null,
      reason: 'webauthn',
      factor: 'webauthn',
      meta: { factor: 'webauthn' },
    })

    return res
  }

  @Post('authenticate/options')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'generate WebAuthn authentication options',
    DTO: SysUserMfaWebauthnAuthenticateOptionsDTO,
  })
  async generateAuthenticationOptions(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
  ) {
    const res = await this.userMfaWebauthnService.generateAuthenticationOptions(
      user.userId,
      deviceId,
    )
    return new SysUserMfaWebauthnAuthenticateOptionsDTO({ options: res })
  }

  @Post('authenticate/verify')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'verify WebAuthn authentication',
    DTO: AuthTokenRotationDTO,
  })
  @UseGuards(AuthRefreshEntryGuard)
  async verifyAuthentication(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: SysUserMfaWebauthnAuthenticateVerifyDTO,
  ) {
    // 端上下文由 RealmGuard 判定；是否回 jti 只看 RT 行 client_type。

    // B7b 归一：mfa 表写腿迁 PG —— 双句柄收成单 em
    // revoke-and-insert：verify 轮换 RT —— 新 jti 回种 cookie，
    // 否则客户端旧 jti 已撤销、下次 refresh 必 40102
    const metricRealm = req.auth?.subject?.realm ?? user.realm ?? 'unknown'
    const metricClientType = req.auth?.subject?.clientType ?? user.ct ?? 'unknown'

    let verification: Awaited<ReturnType<SysUserMfaWebauthnService['verifyAuthentication']>>
    try {
      verification = await this.userMfaWebauthnService.verifyAuthentication(
        jti,
        deviceId,
        user,
        dto,
        ctx.em,
      )
    } catch (error) {
      this.authMetrics?.recordMfaVerify({
        realm: metricRealm,
        clientType: metricClientType,
        factor: 'webauthn',
        success: false,
      })
      // 认证器验证失败留痕（含因子；不含 challenge / 签名 / 凭据材料）。
      this.authAuditService.emit({
        type: WalnutAdminAuthAuditEvent.MFA_VERIFY,
        outcome: 'failure',
        userId: user.userId,
        realm: user.realm ?? null,
        clientType: user.ct ?? null,
        deviceId: deviceId === '' ? null : deviceId,
        sessionId: user.sid ?? null,
        factor: 'webauthn',
        reason: 'verify-failed',
        meta: { factor: 'webauthn' },
      })
      throw error
    }

    this.authMetrics?.recordMfaVerify({
      realm: metricRealm,
      clientType: metricClientType,
      factor: 'webauthn',
      success: true,
    })

    const { accessToken, jti: newJti, clientType: rowClientType } = verification
    this.authCookieService.setRTJtiCookie(req, newJti)

    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }
}
