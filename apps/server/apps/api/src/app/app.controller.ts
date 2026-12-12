import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  RequireClientType,
  RequireRealm,
  WalnutAdminGuardDeviceFree,
} from '@walnut-server/guards'
import { AppRoutes, AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { AppBackendDepsResponseDTO } from './app.dto'
import { AppService } from './app.service'

@Controller(AppRoutes.ROOT)
// F-48（DOC-12）：根 controller 三个端点（/、/auth、/deps）此前无标签，落在无标签组。
@ApiTags('app')
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get(AppRoutes.ROOT)
  // 只收窄到匿名探活 `/`：它必须能在设备引导（/system/device/initial）之前可用。
  // `/auth`（已登录）与 `/deps`（依赖清单）保留设备校验，不继承类级旁路。
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'hello message of the API (i18n translated plain string)',
    primitive: 'string',
  })
  @Public({ reason: 'anonymous hello/probe: no state, secrets or user data' })
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.ADMIN_MOBILE,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  async getHello() {
    return this.appService.getHello()
  }

  @Get(AuthRoutes.BASE)
  @ApiWalnutOkResponse({
    description: 'hello message for authenticated users (i18n translated plain string)',
    primitive: 'string',
  })
  @RequireRealm(Realm.ADMIN)
  async getHelloWithAuth() {
    return this.appService.getHelloAuth()
  }

  @Get(AppRoutes.DEPS)
  @ApiWalnutOkResponse({
    description: 'get backend package.json dependencies',
    DTO: AppBackendDepsResponseDTO,
  })
  @RequireRealm(Realm.ADMIN)
  async getPkgDeps() {
    return this.appService.getPkgDeps()
  }
}
