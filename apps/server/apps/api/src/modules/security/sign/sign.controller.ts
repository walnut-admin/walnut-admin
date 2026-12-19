import type { SchemaObject } from '@nestjs/swagger'
import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { isValidDeviceId } from '@walnut-server/const/app/device'
import { getWalnutAdminDeviceIdWithSource } from '@walnut-server/cookie'
import {
  ApiWalnutOkResponse,
  WalnutAdminSwaggerResponseSuccessSchemeData,
} from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import {
  Public,
  RequireClientType,
  WalnutAdminDecoratorEncryptResponse,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import {
  SecuritySignChallengeRequestDTO,
  SecuritySignChallengeResponseDTO,
  SecuritySignHandShakeRequestDTO,
  SecuritySignService,
  SecuritySignSessionKeyResponseDTO,
} from '@walnut-server/security'
import { ClientType, SecurityRoutes } from '@walnut/contract'

/**
 * F-18（DOC-07）：initial 的 200 只有一个 schema 能表达 —— 返回值是二态：
 * - 首次（或 force = true）：登记客户端 RSA 公钥后返回 true；
 * - 已登记且未 force：直接回吐缓存里的公钥串（PEM）。
 * 所以 data 声明为 oneOf(string, boolean)，而不是挑一种形态说谎。
 */
const SIGN_INITIAL_DATA_SCHEMA: SchemaObject = {
  oneOf: [
    {
      type: 'string',
      description: 'the RSA public key (PEM) already registered for this device',
    },
    {
      type: 'boolean',
      description: 'true when the submitted public key was (re)stored in this call',
    },
  ],
}

/**
 * `/security/sign/*` 只服务 Web / Desktop 的浏览器签名（R1）：native 走 `/sign/miniapp/key` 的
 * per-session signKey。R2 PoP：`initial` 写路径（首次登记 / force 覆盖）必须先 `POST challenge`
 * 拿一次性 RSA-OAEP 挑战、私钥解 nonce 回传（证明持有**本次提交的**私钥；用户拍板 A）。
 * deviceId 只认**签名 cookie**（Web/Desktop 唯一合法载体）：本控制器 DeviceFree，若仍接受
 * `x-device-id` header，知道 deviceId 的匿名请求就能绕过 cookie 进入换钥流程 → 一律 40605。
 */
@Controller(SecurityRoutes.SIGN)
@ApiTags('security/sign')
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
@Public({
  reason:
    'request-signing handshake: RSA public-key registration with proof of possession (anonymous bootstrap)',
})
@RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
@WalnutAdminGuardLockFree()
@WalnutAdminGuardDeviceFree()
// **撤掉类级 @WalnutAdminGuardIpFree()** —— IP 黑名单没有中间件兜底，IpFree 就是端点上显式放弃 IP 维度风控的缺口。同族端点
// `device/initial`（同为 DeviceFree 的引导端点）一直没跳 IP 且工作正常 ⇒ 握手端点
// 不需要这个豁免。回归钉子见 api-spec 的 G14。
export class SecuritySignController {
  constructor(private readonly securitySignService: SecuritySignService) {}

  /**
   * R2 PoP 第一步：申请一次性挑战（RSA-OAEP-SHA256 密文）。
   * 与 initial 同族（IP / Risk 敏感度表内；SignFree / CapFree / DeviceFree / LockFree）。
   */
  @Post('challenge')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'issue a one-time proof-of-possession challenge for signing public-key registration (required for first registration and force overwrite)',
    DTO: SecuritySignChallengeResponseDTO,
  })
  @ApiOperation({
    summary: 'Issue a proof-of-possession challenge for the signing handshake',
  })
  async getChallenge(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SecuritySignChallengeRequestDTO,
  ) {
    return this.securitySignService.challenge(this.requireSignedDeviceId(req), payload)
  }

  @Post('initial')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    description: 'register the client RSA public key for request signing (idempotent unless force)',
    schema: WalnutAdminSwaggerResponseSuccessSchemeData(SIGN_INITIAL_DATA_SCHEMA),
  })
  // 4A：13 个缺 summary 的 op 之一。
  @ApiOperation({
    summary: 'Register the client RSA public key for request signing',
  })
  async initial(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SecuritySignHandShakeRequestDTO,
  ) {
    return this.securitySignService.initial(this.requireSignedDeviceId(req), payload)
  }

  @Post('aes-key')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'get security sign session AES key (aesKey is an RSA envelope payload string)',
    DTO: SecuritySignSessionKeyResponseDTO,
  })
  @WalnutAdminDecoratorEncryptResponse<SecuritySignSessionKeyResponseDTO>('aesKey')
  async getAesKey(@Req() req: IWalnutAdminExpressRequest) {
    const res = await this.securitySignService.getAesKey(this.requireSignedDeviceId(req))
    return new SecuritySignSessionKeyResponseDTO(res)
  }

  /**
   * 只认签名 cookie 里的 deviceId（形态 `d1_` + 32 hex）。
   * 不走 `x-device-id` header：本控制器只开放 Web / Desktop（`@RequireClientType`），
   * 而浏览器 / 桌面壳的合法设备身份只有签名 cookie 这一条腿。
   */
  private requireSignedDeviceId(req: IWalnutAdminExpressRequest): string {
    const resolution = getWalnutAdminDeviceIdWithSource(req)

    if (
      resolution === undefined ||
      resolution.source !== 'cookie' ||
      !isValidDeviceId(resolution.deviceId)
    ) {
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }

    return resolution.deviceId
  }
}
