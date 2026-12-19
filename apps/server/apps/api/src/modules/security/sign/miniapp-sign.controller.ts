import { Controller, HttpCode, HttpStatus, Logger, Post } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import { WalnutAdminExceptionClientNotAllowed } from '@walnut-server/exceptions/business/auth'
import {
  RequireClientType,
  RequireRealm,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { ClientType, Realm, SecurityRoutes } from '@walnut/contract'
import { AuthMiniAppSignKeyResponseDTO } from '@/modules/auth/modules/wechat/dto/wechat.dto'

/**
 * `POST /security/sign/miniapp/key` —— 已退役（Round6 browser-only）。
 * native 切设备 RSA + PoP + /sign/aes-key + 浏览器式 HMAC，不做长期双栈（旧端强制升级）；
 * 本路由保留只为给旧端明确升级信号（40122，不重试、保留会话），不再签发 per-session signKey。
 * SignGuard 已不接受 v1.<kid>.<hmac> / X-Sign-Key-Id（统一 40112），这里不构成旁路。
 * 类级元数据（JWT + Device + Realm/端白名单 + SignFree/CapFree/MFAFree）保留；后续清理另案。
 */
@Controller(SecurityRoutes.SIGN_MINIAPP)
@ApiTags('security/sign')
@WalnutAdminGuardSignFree()
@WalnutAdminGuardCapFree()
@WalnutAdminGuardMFAFree()
@RequireRealm(Realm.APP, Realm.ADMIN)
@RequireClientType(ClientType.MINIAPP, ClientType.MOBILE_APP)
export class SecuritySignMiniAppController {
  private readonly logger = new Logger(SecuritySignMiniAppController.name)

  @Post('key')
  @HttpCode(HttpStatus.OK)
  @ApiWalnutOkResponse({
    description:
      'DEPRECATED / retired: native per-session signKey is no longer issued (always 40122). Upgrade to device RSA + PoP + browser-style HMAC signing (X-Sign raw hex + X-Timestamp + X-Nonce).',
    DTO: AuthMiniAppSignKeyResponseDTO,
  })
  @ApiOperation({
    summary: 'Deprecated: native per-session signKey channel is retired (always 40122)',
    deprecated: true,
  })
  async issueKey(): Promise<never> {
    this.logger.warn(
      'Legacy native signKey issuance requested; channel retired in Round6 (browser-only)',
    )
    throw new WalnutAdminExceptionClientNotAllowed()
  }
}
