import { Module } from '@nestjs/common'
import {
  AuthCookieModule,
  AuthLoginIntentModule,
  AuthRefreshSharedModule,
} from '@walnut-server/auth'
import { AuthRequestOriginGuard } from '../../auth-request-origin.guard'
import { QrController } from './qr.controller'

/**
 * QR 端点的 HTTP 组合根（Q1）。
 *
 * controller 依赖 `LoginIntentQrService`（libs/auth）与 `AuthCookieService`；
 * Origin 守卫沿用 auth 域的现有 provider（无状态，只读 ConfigService）。
 */
@Module({
  imports: [AuthLoginIntentModule, AuthCookieModule, AuthRefreshSharedModule],
  controllers: [QrController],
  providers: [AuthRequestOriginGuard],
})
export class QrModule {}
