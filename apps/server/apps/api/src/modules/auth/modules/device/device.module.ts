import { Module } from '@nestjs/common'
import {
  AuthCookieModule,
  AuthDeviceKeyModule,
  AuthLoginIntentModule,
  AuthRefreshSharedModule,
} from '@walnut-server/auth'
import { AuthRequestOriginGuard } from '../../auth-request-origin.guard'
import { DeviceKeyController } from './device-key.controller'
import { DeviceController } from './device.controller'

/**
 * 桌面端登录相关端点的 HTTP 组合根：device intent 与设备密钥管理。
 *
 * controller 依赖 `LoginIntentDeviceService` / `LoginIntentDeviceKeyService`（libs/auth）
 * 与 `AuthCookieService`（claim 的 RT cookie）；Origin 守卫沿用 auth 域的现有 provider
 * （无状态，只读 ConfigService）。设备密钥模块单独聚合，见 `device-key.module.ts`。
 */
@Module({
  imports: [AuthLoginIntentModule, AuthDeviceKeyModule, AuthCookieModule, AuthRefreshSharedModule],
  controllers: [DeviceController, DeviceKeyController],
  providers: [AuthRequestOriginGuard],
})
export class DeviceModule {}
