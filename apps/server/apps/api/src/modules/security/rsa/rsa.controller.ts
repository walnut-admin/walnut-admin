import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  RequireClientType,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardMFAFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { SecurityRsaService } from '@walnut-server/rsa'
import { ClientType, SecurityRoutes } from '@walnut/contract'

@Controller(SecurityRoutes.RSA)
@ApiTags('security/rsa')
export class SecurityRsaController {
  constructor(private readonly securityRsaService: SecurityRsaService) {}

  @Get('public-key')
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardMFAFree()
  @ApiWalnutOkResponse({
    description: 'get the current RSA public key (PEM) used by clients to encrypt request payloads',
    primitive: 'string',
  })
  @Public({ reason: 'RSA public key: public encryption material used before login' })
  // Round6：四端统一 RSA 字段加密，native 也取服务端公钥（DeviceGuard 仍生效，native 用
  // 已登记的 x-device-id header）。R1 的 Web/Desktop-only 收窄随 A 方案撤销。
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async getPublicKey() {
    return this.securityRsaService.getCurrentRsaPublicKey()
  }
}
