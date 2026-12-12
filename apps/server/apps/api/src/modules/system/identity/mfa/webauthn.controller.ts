import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthRefreshEntryGuard,
  AuthTokenRotationDTO,
  resolveClientContext,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
} from '@walnut-server/guards'
import {
  SysUserMfaWebauthnAuthenticateOptionsDTO,
  SysUserMfaWebauthnAuthenticateVerifyDTO,
  SysUserMfaWebauthnRegisterOptionsDTO,
  SysUserMfaWebauthnRegisterResponseDTO,
  SysUserMfaWebauthnRegisterVerifyDTO,
  SysUserMfaWebauthnService,
} from '@walnut-server/identity'
import { Realm, SystemRoutes } from '@walnut/contract'

@Controller(SystemRoutes.USER_MFA_WEBAUTHN)
@ApiTags('system/user/mfa/webauthn')
@RequireRealm(Realm.ADMIN)
@WalnutAdminGuardMFAFree()
@WalnutAdminGuardLockFree()
export class SysUserMfaWebauthnController {
  constructor(
    private readonly userMfaWebauthnService: SysUserMfaWebauthnService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post('register/options')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'generate WebAuthn registration options',
    DTO: SysUserMfaWebauthnRegisterResponseDTO,
  })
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
  async verifyAndSaveRegistration(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @Body() dto: SysUserMfaWebauthnRegisterVerifyDTO,
  ) {
    return this.userMfaWebauthnService.verifyAndSaveRegistration(
      user.userId,
      deviceId,
      dto.name,
      dto.response,
      // finish 腿原子消费 MFA_ENROLL 票
      { reauthToken: dto?.reauthToken ?? '', sessionId: user.sid ?? '' },
    )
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
    // 收口：端上下文先于任何写腿解析 —— 非法 clientType 必须在轮换
    // 之前以 40099 失败，不能出现「RT 已轮换、cookie 已回种、响应却报错」的半成功态。
    // 是否回 jti 只看 RT 行的 client_type（服务端权威值），不看这里解析出的自报端。
    resolveClientContext(req)

    // B7b 归一：mfa 表写腿迁 PG —— 双句柄收成单 em
    // revoke-and-insert：verify 轮换 RT —— 新 jti 回种 cookie，
    // 否则客户端旧 jti 已撤销、下次 refresh 必 40102
    const {
      accessToken,
      jti: newJti,
      clientType: rowClientType,
    } = await this.userMfaWebauthnService.verifyAuthentication(jti, deviceId, user, dto, ctx.em)
    this.authCookieService.setRTJtiCookie(req, newJti)

    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }
}
