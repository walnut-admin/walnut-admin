import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
} from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AuthSessionKeyService,
  SessionKeyChallengeRequestDTO,
  SessionKeyChallengeResponseDTO,
  SessionKeyRegisterRequestDTO,
  SessionKeyRegisterResponseDTO,
  SessionKeyRotateRequestDTO,
  SessionKeyRotateResponseDTO,
  SessionKeyStatusResponseDTO,
} from '@walnut-server/auth'
import { SecuritySessionKeySettingService } from '@walnut-server/auth/modules/session-key/session-key.setting.service'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import {
  AuthenticatedOnly,
  resolveSignDeviceSource,
  WalnutAdminDecoratorThrottle,
  WalnutAdminDecoratorUser,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes } from '@walnut/contract'

/**
 * 会话 P-256（Sign v3）公钥生命周期（ADR 0055 §5.1）：challenge / register / status SignFree；
 * rotate / revoke 走签名链。全部 `@AuthenticatedOnly()` + 设备绑定（`resolveSignDeviceSource`），
 * 不 DeviceFree / RiskFree / CapFree / LockFree；realm 接受 admin / app，四端均可用。
 * status / challenge / register MFAFree：challenge/register 靠 isFreshLogin（5min + 已启用 MFA 时
 * 要求本会话 verified cache）+ PoP + sid 自洽；首绑 MFA 前（`mfaSetup=false`）的 fresh 会话可登记
 * sk1 走 v3 完成 reauth/绑定；已启用 MFA 的 pending 会话 isFreshLogin=false → 不能登记 sk1。
 * 身份取 AT、设备取 `resolveSignDeviceSource`；不信任 body/头里的 userId / sid / deviceId。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */
@Controller(AuthRoutes.SESSION_KEY)
@ApiTags('auth/session-key')
@AuthenticatedOnly()
export class AuthSessionKeyController {
  private readonly logger = new Logger(AuthSessionKeyController.name)

  constructor(private readonly sessionKeyService: AuthSessionKeyService) {}

  @Post('challenge')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description:
      'Issue a one-time (120s) proof-of-possession challenge for session P-256 key registration or rotation',
    DTO: SessionKeyChallengeResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(SecuritySessionKeySettingService)
  async challenge(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SessionKeyChallengeRequestDTO,
  ) {
    return this.sessionKeyService.challenge(this.actorOf(user, req), {
      purpose: payload.purpose,
      ...(typeof payload.previousKid === 'string' && payload.previousKid !== ''
        ? { previousKid: payload.previousKid }
        : {}),
    })
  }

  @Post('register')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description:
      'Register the per-session P-256 public key for this sid (fresh-login 5min, proof-of-possession, no previous key)',
    DTO: SessionKeyRegisterResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(SecuritySessionKeySettingService)
  async register(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SessionKeyRegisterRequestDTO,
  ) {
    return this.sessionKeyService.register(this.actorOf(user, req), {
      challengeId: payload.challengeId,
      kid: payload.kid,
      alg: payload.alg,
      publicKey: payload.publicKey,
      signature: payload.signature,
    })
  }

  @Post('rotate')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'Rotate the per-session P-256 key: new-key PoP + old-key proof; old kid stays valid for a 120s grace',
    DTO: SessionKeyRotateResponseDTO,
  })
  @WalnutAdminDecoratorThrottle(SecuritySessionKeySettingService)
  async rotate(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SessionKeyRotateRequestDTO,
  ) {
    return this.sessionKeyService.rotate(this.actorOf(user, req), {
      challengeId: payload.challengeId,
      kid: payload.kid,
      alg: payload.alg,
      publicKey: payload.publicKey,
      signature: payload.signature,
      previousKid: payload.previousKid,
      previousSignature: payload.previousSignature,
    })
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'Revoke the per-session P-256 key of this sid (session is kept; state=revoked; re-login required)',
    primitive: 'boolean',
  })
  async revoke(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
  ) {
    return this.sessionKeyService.revoke(this.actorOf(user, req))
  }

  @Get('status')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description:
      'Current session P-256 key status, registration precheck and server sign version capabilities',
    DTO: SessionKeyStatusResponseDTO,
  })
  async status(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @Req() req: IWalnutAdminExpressRequest,
  ) {
    return this.sessionKeyService.status(this.actorOf(user, req))
  }

  /**
   * 设备身份唯一来源：按 clientType 走 `resolveSignDeviceSource`（浏览器只认签名 DEVICE_ID
   * cookie；native 只认 AT 绑定的 `x-device-id`）。失败统一 40605（不区分原因，避免泄露 AT 有效性）。
   */
  private requireDeviceId(req: IWalnutAdminExpressRequest): string {
    const resolution = resolveSignDeviceSource(req, { validateDeviceId: true })

    if (!resolution.ok) {
      this.logger.warn(
        `Session key device rejected: reason=${resolution.reason}, ` +
          `client=${resolution.profile.clientType}, native=${resolution.profile.native}`,
      )
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }

    return resolution.deviceId
  }

  private actorOf(
    user: IWalnutAdminAccessTokenPayload,
    req: IWalnutAdminExpressRequest,
  ): {
    userId: string
    sid: string
    deviceId: string
    realm?: IWalnutAdminRealm | null
    clientType?: IWalnutAdminClientType | null
    mfaVerified?: boolean
    mfaSetup?: boolean
  } {
    const subject = req.auth?.subject

    return {
      userId: user.userId,
      sid: user.sid ?? subject?.sessionId ?? '',
      deviceId: this.requireDeviceId(req),
      realm: subject?.realm ?? user.realm ?? null,
      clientType: subject?.clientType ?? user.ct ?? null,
      mfaVerified: user.mfaVerified,
      mfaSetup: user.mfaSetup,
    }
  }
}
