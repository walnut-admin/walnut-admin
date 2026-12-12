import { Module } from '@nestjs/common'
import { AuthCookieModule, AuthLoginIntentModule } from '@walnut-server/auth'
import { AuthRequestOriginGuard } from '../../auth-request-origin.guard'
import { DeviceController } from './device.controller'

/**
 * 本机桌面端一键登录（device intent）端点的 HTTP 组合根。
 *
 * controller 依赖 `LoginIntentDeviceService`（libs/auth）与 `AuthCookieService`
 * （claim 的 RT cookie）；Origin 守卫沿用 auth 域的现有 provider（无状态，只读 ConfigService）。
 */
@Module({
  imports: [AuthLoginIntentModule, AuthCookieModule],
  controllers: [DeviceController],
  providers: [AuthRequestOriginGuard],
})
export class DeviceModule {}
