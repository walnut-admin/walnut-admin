import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { LoginIntentDeviceKeyService } from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import {
  RequireClientType,
  RequireRealm,
  WalnutAdminDecoratorDeviceId,
  WalnutAdminDecoratorUser,
} from '@walnut-server/guards'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import {
  DeviceKeyListResponseDTO,
  DeviceKeyMetadataDTO,
  DeviceKeyRegisterRequestDTO,
  DeviceKeyRevokeRequestDTO,
  DeviceKeyRevokeResponseDTO,
  DeviceKeyRotateRequestDTO,
  DeviceKeyRotateResponseDTO,
} from './device-key.dto'

/**
 * 桌面设备密钥（注册 / 轮换 / 吊销 / 列表）· 服务端端点。
 *
 * controller 前缀 = contract `AuthRoutes.DEVICE_KEY`（`/auth/device/key`），方法级相对段
 * 与 `AuthRoutes.DEVICE_KEY_ROTATE / REVOKE / LIST` 逐字对应。身份要求只由内核 metadata
 * 表达：`@RequireRealm(admin)` + `@RequireClientType(admin-desktop)` —— 设备密钥只给桌面壳，
 * admin-web / miniapp / mobile-app 一律 40122。`deviceId` 只从 AT 会话事实取（不读 body）；
 * 开关 `app.auth.deviceLogin=0` 时四个端点统一 50301（ADR 0042 Decision 6）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
@Controller(AuthRoutes.DEVICE_KEY)
@ApiTags('auth/device')
@RequireRealm(Realm.ADMIN)
@RequireClientType(ClientType.ADMIN_DESKTOP)
export class DeviceKeyController {
  constructor(private readonly deviceKeyService: LoginIntentDeviceKeyService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'Register the active device key for this desktop device (one active key per device)',
    DTO: DeviceKeyMetadataDTO,
  })
  async register(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() cookieDeviceId: string,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceKeyRegisterRequestDTO,
  ) {
    return new DeviceKeyMetadataDTO(
      await this.deviceKeyService.register({
        deviceId: this.resolveDeviceId(req, cookieDeviceId),
        userId: user.userId,
        keyId: payload.keyId,
        publicKey: payload.publicKey,
        alg: payload.alg,
        deviceLabel: payload.deviceLabel,
      }),
    )
  }

  @Post('rotate')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Rotate the active device key (old -> rotated, new -> active, one transaction)',
    DTO: DeviceKeyRotateResponseDTO,
  })
  async rotate(
    @WalnutAdminDecoratorUser() user: IWalnutAdminAccessTokenPayload,
    @WalnutAdminDecoratorDeviceId() cookieDeviceId: string,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceKeyRotateRequestDTO,
  ) {
    const result = await this.deviceKeyService.rotate({
      deviceId: this.resolveDeviceId(req, cookieDeviceId),
      userId: user.userId,
      oldKeyId: payload.oldKeyId,
      keyId: payload.keyId,
      publicKey: payload.publicKey,
      alg: payload.alg,
      deviceLabel: payload.deviceLabel,
    })

    return new DeviceKeyRotateResponseDTO({
      previousKeyId: result.previousKeyId,
      key: new DeviceKeyMetadataDTO(result.key),
    })
  }

  @Post('revoke')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'Revoke a device key of this device (idempotent; revoked keys never come back)',
    DTO: DeviceKeyRevokeResponseDTO,
  })
  async revoke(
    @WalnutAdminDecoratorDeviceId() cookieDeviceId: string,
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: DeviceKeyRevokeRequestDTO,
  ) {
    const result = await this.deviceKeyService.revoke({
      deviceId: this.resolveDeviceId(req, cookieDeviceId),
      keyId: payload.keyId,
    })

    return new DeviceKeyRevokeResponseDTO(result)
  }

  @Get('list')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'List device keys of the current desktop device only (includes rotated / revoked)',
    DTO: DeviceKeyListResponseDTO,
  })
  async list(
    @WalnutAdminDecoratorDeviceId() cookieDeviceId: string,
    @Req() req: IWalnutAdminExpressRequest,
  ) {
    const items = await this.deviceKeyService.list(this.resolveDeviceId(req, cookieDeviceId))

    return new DeviceKeyListResponseDTO({
      items: items.map((item) => new DeviceKeyMetadataDTO(item)),
    })
  }

  /**
   * 设备身份唯一来源：JWT 校验成功后的 `req.auth.subject.deviceId`（AT `sid` 对应会话键
   * 里的 deviceId）；`@WalnutAdminDecoratorDeviceId()` 只是同一值的 cookie / header 读取面，
   * 仅作兜底。请求体里的 deviceId / userId 一律不读。
   */
  private resolveDeviceId(req: IWalnutAdminExpressRequest, cookieDeviceId: string): string {
    const subjectDeviceId = req.auth?.subject?.deviceId
    const deviceId =
      typeof subjectDeviceId === 'string' && subjectDeviceId !== ''
        ? subjectDeviceId
        : cookieDeviceId

    if (typeof deviceId !== 'string' || deviceId === '') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    return deviceId
  }
}
