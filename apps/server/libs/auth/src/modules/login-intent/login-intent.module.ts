import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'
import { AuthSharedModule } from '../shared/shared.module'
import { AuthDeviceKeyRepositoryService } from './device-key.repo'
import { AuthDeviceKeyEntity } from './entity/device-key.entity'
import { LoginIntentDeviceService } from './login-intent.device.service'
import { LoginIntentQrService } from './login-intent.qr.service'
import { LoginIntentSettingService } from './login-intent.setting.service'
import { LoginIntentSummaryService } from './login-intent.summary.service'
import { LoginIntentTicketService } from './login-intent.ticket.service'

/**
 * Login intent：纯 Redis 状态机 + QR 端点编排 + 设备密钥数据面。
 * TicketService 无 HTTP；SettingService 管 `app.auth.qrcode`（未配置 / 0 → 50301）；
 * QrService 做 realm 显式校验 / 错误码映射 / exchange 签发；SummaryService 签桌面摘要；
 * DeviceService 是本机桌面端一键登录的编排（device intent）；设备密钥仓库只做数据访问。
 * 签发依赖来自 AuthSharedModule；controller / DTO 留 app（swagger 注册序与 guard 组合根）。
 * 设备 / 摘要服务在此导出，DeviceModule 才能经本模块解析 DeviceController 的注入。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AuthDeviceKeyEntity], WalnutPGConnectionName),
    AuthSharedModule,
  ],
  controllers: [],
  providers: [
    LoginIntentTicketService,
    LoginIntentSettingService,
    LoginIntentQrService,
    LoginIntentSummaryService,
    LoginIntentDeviceService,
    AuthDeviceKeyRepositoryService,
  ],
  exports: [
    LoginIntentTicketService,
    LoginIntentSettingService,
    LoginIntentQrService,
    LoginIntentSummaryService,
    LoginIntentDeviceService,
    AuthDeviceKeyRepositoryService,
  ],
})
export class AuthLoginIntentModule {}
