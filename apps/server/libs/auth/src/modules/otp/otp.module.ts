import { Module } from '@nestjs/common'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AuthSharedModule } from '../shared/shared.module'
import { OtpService } from './otp.service'
import { OtpStrategy } from './otp.strategy'
import { OtpSharedModule } from './shared/otp.shared.module'

/**
 * `OtpSettingService` 的唯一 owner 是 `OtpSharedModule`（@Global，见其注释）；
 * 本模块只 import 它、不再重复 provide —— 双 provider 会让 Nest 为同一 token 构造
 * 两份实例并各自持有 `AppSettings` memo，配置更新后出现两套口径严重漂移。
 */
@Module({
  imports: [OtpSharedModule, AuthSharedModule, SysUserIdentitySharedModule],
  providers: [OtpService, OtpStrategy],
  exports: [OtpService],
})
export class OtpModule {}
