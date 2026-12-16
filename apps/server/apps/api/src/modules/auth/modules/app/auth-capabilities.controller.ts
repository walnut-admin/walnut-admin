import { Controller, Get, Req } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import {
  AppAuthCapabilitiesService,
  AuthCapabilitiesDTO,
  resolveClientTransportFacts,
} from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes } from '@walnut/contract'

/**
 * 统一认证能力探测：`GET /auth/capabilities`。
 *
 * 公开只读：`@Public` + SignFree + CapFree + DeviceFree —— 不读任何用户标识、
 * 不校验凭据、不返回密钥 / 模板 / 供应商账号；只回载体能力、通道可用性与注册
 * 策略摘要（布尔 / 枚举）。客户端形态取自请求声明头，未声明按 admin-web。
 * 旧 `/auth/app/capabilities` 保持兼容并由同一 service 提供。
 */
@Controller(AuthRoutes.BASE)
@ApiTags('auth/capabilities')
export class AuthCapabilitiesController {
  constructor(private readonly capabilitiesService: AppAuthCapabilitiesService) {}

  @Get('capabilities')
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'Unified auth capabilities (public read-only probe)',
    DTO: AuthCapabilitiesDTO,
  })
  @Public({
    reason:
      'unified login capability probe: carrier capabilities, channel booleans and registration summary only',
  })
  async getCapabilities(@Req() req: IWalnutAdminExpressRequest) {
    const clientContext = resolveClientTransportFacts(req)
    return this.capabilitiesService.getUnifiedCapabilities(clientContext.clientType)
  }
}
