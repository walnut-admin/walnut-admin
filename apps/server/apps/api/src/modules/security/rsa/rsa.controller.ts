import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  RequireClientType,
  WalnutAdminGuardCapFree,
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
  @ApiWalnutOkResponse({
    description: 'get the current RSA public key (PEM) used by clients to encrypt request payloads',
    primitive: 'string',
  })
  @Public({ reason: 'RSA public key: public encryption material used before login' })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.ADMIN_MOBILE,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async getPublicKey() {
    return this.securityRsaService.getCurrentRsaPublicKey()
  }
}
