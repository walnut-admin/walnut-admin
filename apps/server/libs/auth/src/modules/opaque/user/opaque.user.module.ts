import { Module } from '@nestjs/common'
import { AuthPasswordModule } from '../../password/auth-password.module'
import { AuthSharedModule } from '../../shared/shared.module'
import { AuthSignoutModule } from '../../signout/signout.module'
import { AuthOpaqueCoreModule } from '../core/opaque.core.module'
import {
  AuthOpaqueLoginSettingService,
  AuthOpaqueLoginStartSettingService,
} from './opaque.user.login.setting.service'
import { AuthOpaqueUserService } from './opaque.user.service'
import { AuthOpaqueUserStrategy } from './opaque.user.strategy'

@Module({
  imports: [AuthSharedModule, AuthOpaqueCoreModule, AuthSignoutModule, AuthPasswordModule],
  providers: [
    AuthOpaqueUserService,
    AuthOpaqueUserStrategy,
    AuthOpaqueLoginSettingService,
    AuthOpaqueLoginStartSettingService,
  ],
  // controller（app 侧）直接注入 AuthPasswordService；导出模块即导出其 service
  exports: [
    AuthOpaqueUserService,
    AuthPasswordModule,
    AuthOpaqueLoginSettingService,
    AuthOpaqueLoginStartSettingService,
  ],
})
export class AuthOpaqueUserModule {}
