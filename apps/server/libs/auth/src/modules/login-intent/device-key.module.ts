import { Module } from '@nestjs/common'
import { LoginIntentDeviceKeyService } from './device-key.service'
import { AuthLoginIntentModule } from './login-intent.module'

/**
 * 桌面设备密钥端点的数据面组合根。
 *
 * 单独成模块而不是塞进 `AuthLoginIntentModule`：设备密钥端点只有 4 个自助 handler，
 * 依赖面（repo 的写面 + `app.auth.deviceLogin` 开关）与 device intent 状态机不重叠；
 * `AuthLoginIntentModule` 继续作为 repo / 开关服务的唯一提供者，本模块只做聚合导出。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
@Module({
  imports: [AuthLoginIntentModule],
  providers: [LoginIntentDeviceKeyService],
  exports: [LoginIntentDeviceKeyService],
})
export class AuthDeviceKeyModule {}
