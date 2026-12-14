import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { AppAuthCapabilitiesDTO, AppAuthCapabilitiesService } from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes } from '@walnut/contract'

/**
 * app realm 登录能力探测（B2；B3 小程序登录页消费）。
 *
 * 公开只读：`@Public`（JwtFree）+ SignFree + CapFree + DeviceFree —— 不读任何用户标识、
 * 不校验凭据、不返回密钥 / 模板 / 供应商账号。风险分级在
 * `risk.sensitivity.ts` 显式登记 fail-open（`/auth/**` 全量对账会强制这条）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.6 / §4.3
 */
@Controller(AuthRoutes.APP)
@ApiTags('auth/app')
export class AppAuthCapabilitiesController {
  constructor(private readonly capabilitiesService: AppAuthCapabilitiesService) {}

  @Get('capabilities')
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'App realm auth capabilities (public read-only probe)',
    DTO: AppAuthCapabilitiesDTO,
  })
  @Public({
    reason: 'app login page capability probe: booleans only, no identifiers or credentials',
  })
  async getCapabilities() {
    return this.capabilitiesService.getCapabilities()
  }
}
