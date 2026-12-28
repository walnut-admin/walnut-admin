import type { SchemaObject } from '@nestjs/swagger'
import { Body, Controller, HttpCode, HttpStatus, Logger, Post, Req } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import {
  ApiWalnutOkResponse,
  WalnutAdminSwaggerResponseSuccessSchemeData,
} from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionDeviceNotAcceptable } from '@walnut-server/exceptions/base/406'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import {
  AuthenticatedOnly,
  Public,
  RequireClientType,
  resolveSignDeviceSource,
  WalnutAdminDecoratorEncryptResponse,
  WalnutAdminDecoratorResponseSignBootstrap,
  WalnutAdminDecoratorThrottle,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardLockFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import {
  SecuritySignChallengeRequestDTO,
  SecuritySignChallengeResponseDTO,
  SecuritySignHandShakeRequestDTO,
  SecuritySignResetRequestDTO,
  SecuritySignService,
  SecuritySignSessionKeyResponseDTO,
} from '@walnut-server/security'
import { SecuritySignSettingService } from '@walnut-server/security/sign/sign.setting.service'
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
 * `/security/sign/*`：四端统一 RSA + PoP + aes-key 握手（旧 native signKey 通道已删）。
 * deviceId 由 `resolveSignDeviceSource` 裁决：admin/desktop 只认签名 DEVICE_ID cookie；native 需有效 AT +
 * `x-device-id` 且与会话绑定（匿名 / 缺失 / 错配 → 拒绝，不回落 cookie）。MFAFree（Round7）：仅跳 MFA
 * 检查，避免 MFA-pending 会话在 `/auth/mfa/verify` 前握手被 40115 死锁；业务端点门不变。
 * SEC-5（Round8）：`challenge` 匿名可达（RSA-OAEP + Redis 写放大面），方法级挂
 * `@WalnutAdminDecoratorThrottle(SecuritySignSettingService)`（IP 20 次/60s → 42900）。全局顺序
 * Sign → Lock → Throttler：类级 SignFree 让 Sign 直接放行，Throttler 仍在控制器前生效；
 * `initial`（设备锁 + 一次性 challenge + PoP）/ `aes-key` 不挂桶，避免正常重试被误伤。
 */
@Controller(SecurityRoutes.SIGN)
@ApiTags('security/sign')
@WalnutAdminDecoratorResponseSignBootstrap()
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
// MFA-pending 会话（AT 已签发、mfaVerified=false）在验 MFA 前仍需通过本身为
// SignFree 的握手取 aesKey/登记设备 RSA；旧 native signKey 控制器同样 MFAFree。
// 这里只放行 RSA 公钥登记/挑战/aesKey 下发，不改变后续受保护端点的 MFA 门。
@WalnutAdminGuardMFAFree()
@RequireClientType(
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
)
@WalnutAdminGuardLockFree()
@WalnutAdminGuardDeviceFree()
// **撤掉类级 @WalnutAdminGuardIpFree()** —— IP 黑名单没有中间件兜底，IpFree 就是端点上显式放弃 IP 维度风控的缺口。同族端点
// `device/initial`（同为 DeviceFree 的引导端点）一直没跳 IP 且工作正常 ⇒ 握手端点
// 不需要这个豁免。回归钉子见 api-spec 的 G14。
export class SecuritySignController {
  private readonly logger = new Logger(SecuritySignController.name)

  constructor(private readonly securitySignService: SecuritySignService) {}

  /**
   * R2 PoP 第一步：申请一次性挑战（RSA-OAEP-SHA256 密文）。
   * 与 initial 同族（IP / Risk 敏感度表内；SignFree / CapFree / DeviceFree / LockFree）。
   * SEC-5：按 `req.realIp` 限流 20 次/60s（`SecuritySignSettingService` + 共享 Redis
   * `<prefix>:THROTTLE:*` 桶；独立于 device/cap 的桶）；超限 42900 + Retry-After。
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
  @WalnutAdminDecoratorThrottle(SecuritySignSettingService)
  @Public({
    // 可选 JWT：admin/desktop 匿名 PoP（无 AT）；native 登录后带 AT 绑定（见上方 deviceId 规则）。
    auth: 'optional',
    reason:
      'request-signing handshake challenge: admin/desktop anonymous PoP via signed device cookie, native authenticated via AT-bound x-device-id',
  })
  async getChallenge(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SecuritySignChallengeRequestDTO,
  ) {
    return this.securitySignService.challenge(this.requireSignDeviceId(req), payload)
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
  @Public({
    auth: 'optional',
    reason:
      'request-signing handshake registration: RSA public-key registration with proof of possession; admin/desktop anonymous via signed device cookie, native authenticated via AT-bound x-device-id',
  })
  async initial(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SecuritySignHandShakeRequestDTO,
  ) {
    return this.securitySignService.initial(this.requireSignDeviceId(req), payload)
  }

  @Post('aes-key')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description: 'get security sign session AES key (aesKey is an RSA envelope payload string)',
    DTO: SecuritySignSessionKeyResponseDTO,
  })
  @WalnutAdminDecoratorEncryptResponse<SecuritySignSessionKeyResponseDTO>('aesKey')
  @Public({
    auth: 'optional',
    reason:
      'request-signing handshake AES key: admin/desktop anonymous PoP via signed device cookie, native authenticated via AT-bound x-device-id',
  })
  async getAesKey(@Req() req: IWalnutAdminExpressRequest) {
    const res = await this.securitySignService.getAesKey(this.requireSignDeviceId(req))
    return new SecuritySignSessionKeyResponseDTO(res)
  }

  /**
   * R2-B 丢钥安全重置：清设备 RSA 公钥 + aesKey + sign ticket。
   * 属「签名通道引导族」→ SignFree（重置就是为了修好已损坏的签名通道）；但鉴权不降级：
   * `@AuthenticatedOnly` 要求有效 AT + 设备绑定（cookie / AT 绑定的 x-device-id）+ 高敏验证
   * （`SecuritySignService.reset` 强制；缺证明 → 40119，绝不匿名放行）。
   */
  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description:
      'reset the device signing key after proving a fresh login / MFA step-up (clears RSA public key, aesKey and sign ticket)',
    primitive: 'boolean',
  })
  @ApiOperation({
    summary: 'Reset the device signing key (old private key lost or corrupted)',
  })
  @AuthenticatedOnly()
  async reset(
    @Req() req: IWalnutAdminExpressRequest,
    @Body() payload: SecuritySignResetRequestDTO,
  ) {
    const user = req.user
    if (user === undefined || user === null) {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    const deviceId = this.requireSignDeviceId(req)
    const subject = req.auth?.subject

    // AT ↔ 设备绑定：JWT 校验按 (userId, deviceId, sid) 会话键取会话，这里再核对请求级上下文
    // 写下的 subject.deviceId（与签名 cookie / AT 绑定 header 同源）。缺 subject（上下文写失败）
    // 不新增拒绝面，JWT 层已经绑定过。
    if (subject !== undefined && subject !== null && subject.deviceId !== deviceId) {
      this.logger.warn(
        `Sign reset rejected: access token is bound to another device (client=${req.user?.ct ?? 'unknown'})`,
      )
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }

    return this.securitySignService.reset(
      {
        userId: subject?.userId ?? user.userId,
        sessionId: subject?.sessionId ?? user.sid ?? '',
        deviceId,
        clientType: subject?.clientType ?? user.ct,
        mfaVerified: user.mfaVerified,
        mfaSetup: user.mfaSetup,
      },
      payload,
    )
  }

  /**
   * 解析并校验 deviceId（形态 `d1_` + 32 hex）：来源 / AT 绑定规则由 `resolveSignDeviceSource`
   * 按 clientType/上下文统一裁决；本控制器只把拒绝映射成既有 40605（admin header-only 历史口径，
   * native 匿名 / 无 AT / 错配同码，不区分原因避免泄露 AT 有效性）。
   */
  private requireSignDeviceId(req: IWalnutAdminExpressRequest): string {
    const resolution = resolveSignDeviceSource(req, { validateDeviceId: true })

    if (!resolution.ok) {
      this.logger.warn(
        `Sign handshake device rejected: reason=${resolution.reason}, ` +
          `client=${resolution.profile.clientType}, native=${resolution.profile.native}`,
      )
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }

    return resolution.deviceId
  }
}
