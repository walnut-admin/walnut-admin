import { Module } from '@nestjs/common'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AuthPasswordModule } from '../../password/auth-password.module'
import { AuthSharedModule } from '../../shared/shared.module'
import { AuthSignoutModule } from '../../signout/signout.module'
import { AuthOpaqueCoreModule } from '../core/opaque.core.module'
import { AuthOpaqueLoginService } from './opaque.login.service'
import {
  AuthOpaqueLoginSettingService,
  AuthOpaqueLoginStartSettingService,
} from './opaque.user.login.setting.service'
import { AuthOpaqueUserService } from './opaque.user.service'
import { AuthOpaqueUserStrategy } from './opaque.user.strategy'

@Module({
  imports: [
    AuthSharedModule,
    AuthOpaqueCoreModule,
    AuthSignoutModule,
    AuthPasswordModule,
    SysUserIdentitySharedModule,
  ],
  providers: [
    AuthOpaqueUserService,
    AuthOpaqueUserStrategy,
    AuthOpaqueLoginService,
    AuthOpaqueLoginSettingService,
    AuthOpaqueLoginStartSettingService,
  ],
  // controller（app 侧）直接注入 AuthPasswordService / AuthOpaqueLoginService；导出模块即导出其 service
  exports: [
    AuthOpaqueUserService,
    AuthOpaqueLoginService,
    AuthPasswordModule,
    AuthOpaqueLoginSettingService,
    AuthOpaqueLoginStartSettingService,
  ],
})
export class AuthOpaqueUserModule {}
