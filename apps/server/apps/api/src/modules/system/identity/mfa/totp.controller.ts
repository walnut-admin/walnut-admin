import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBody, ApiTags } from '@nestjs/swagger'
import {
  AuthCookieService,
  AuthRefreshEntryGuard,
  AuthTokenRotationDTO,
  shouldExposeRefreshTokenInBody,
} from '@walnut-server/auth'

import type { WalnutTxContext } from '@walnut-server/db'
import { WalnutTx, WalnutTxSession } from '@walnut-server/db'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorHasPermission,
  WalnutAdminDecoratorJti,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
} from '@walnut-server/guards'
import {
  SysUserMfaBindTotpDTO,
  SysUserMfaBindTotpResponseDTO,
  SysUserMfaDeviceVerifyTotpDTO,
  SysUserMfaGenerateTotpDTO,
  SysUserMfaGenerateTotpResponseDTO,
  SysUserMfaTotpService,
  SysUserMfaUpdateStatusDTO,
} from '@walnut-server/identity'
import { ClientType, Realm, SystemPermissions, SystemRoutes } from '@walnut/contract'

// 该 controller 目前只有 updateStatus 一个受权限门禁的端点；generate / bind / unbind /
// verify 是登录态自助流程（MFAFree / LockFree 放行），不挂权限点。历史遗留的
// showQrcode / rebind / showBackupCodes 三个权限常量从未有端点，随 C3 上收一并删除。
@Controller(SystemRoutes.USER_MFA_TOTP)
@ApiTags('system/user/mfa/totp')
@RequireRealm(Realm.ADMIN)
// K7c：miniapp / mobile-app 的 admin 会话走同一条 TOTP 第二因子通道（显式收窄）。
@RequireClientType(
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
)
@WalnutAdminGuardMFAFree()
@WalnutAdminGuardLockFree()
export class SysUserMfaTotpController {
  constructor(
    private readonly userMfaTotpService: SysUserMfaTotpService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post('generate')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiBody({ type: SysUserMfaGenerateTotpDTO })
  @ApiWalnutOkResponse({
    description: 'generate TOTP secret and QR code',
    DTO: SysUserMfaGenerateTotpResponseDTO,
  })
  async generateTotp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() body: Record<string, unknown>,
  ) {
    const reauthToken = typeof body?.reauthToken === 'string' ? body.reauthToken : ''

    // 首绑/换绑必须携带 MFA_ENROLL 再认证 ticket（缺失/无效 ⇒ 40103）
    const res = await this.userMfaTotpService.generateTotp(
      user.userId,
      deviceId,
      { reauthToken, sessionId: user.sid ?? '' },
      ctx.em,
    )
    return new SysUserMfaGenerateTotpResponseDTO(res)
  }

  @Post('bind')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'bind TOTP device',
    DTO: SysUserMfaBindTotpResponseDTO,
  })
  async bindTotp(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: SysUserMfaBindTotpDTO,
  ) {
    // 绑定成功签发「第二因子已证明」ticket（键含 AT 的 sid）；消费 MFA_ENROLL 票
    const res = await this.userMfaTotpService.bindTotp(
      user.userId,
      deviceId,
      dto,
      { reauthToken: dto?.reauthToken ?? '', sessionId: user.sid ?? '' },
      ctx.em,
    )
    return new SysUserMfaBindTotpResponseDTO(res)
  }

  @Delete('unbind')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'unbind TOTP device',
    primitive: 'boolean',
  })
  async unbindDevice(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
  ) {
    return this.userMfaTotpService.unbindTotp(user.userId, deviceId, user.sid ?? '', ctx.em)
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'verify TOTP',
    DTO: AuthTokenRotationDTO,
  })
  @UseGuards(AuthRefreshEntryGuard)
  async verifyTotp(
    @WalnutAdminDecoratorJti() jti: string,
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() dto: SysUserMfaDeviceVerifyTotpDTO,
  ) {
    // 端上下文由 RealmGuard 判定；是否回 jti 只看 RT 行 client_type。

    // B7b 归一：mfa 表写腿迁 PG —— 双句柄收成单 em
    // revoke-and-insert：verify 轮换 RT —— 新 jti 回种 cookie，
    // 否则客户端旧 jti 已撤销、下次 refresh 必 40102
    const {
      accessToken,
      jti: newJti,
      clientType: rowClientType,
    } = await this.userMfaTotpService.verifyTotp(jti, deviceId, user, dto, ctx.em)
    this.authCookieService.setRTJtiCookie(req, newJti)

    return new AuthTokenRotationDTO({
      accessToken,
      clientType: rowClientType,
      ...(shouldExposeRefreshTokenInBody(rowClientType) ? { refreshToken: newJti } : {}),
    })
  }

  @Put('status')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.MFA_TOTP.UPDATE_STATUS)
  @WalnutTx()
  @ApiWalnutOkResponse({
    description: 'update TOTP device status',
    primitive: 'boolean',
  })
  async updateStatus(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() deviceId: string,
    @WalnutTxSession() ctx: WalnutTxContext,
    @Body() dto: SysUserMfaUpdateStatusDTO,
  ) {
    return this.userMfaTotpService.updateStatus(
      user.userId,
      deviceId,
      user.sid ?? '',
      dto.status,
      ctx.em,
    )
  }
}
