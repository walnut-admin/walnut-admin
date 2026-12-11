import { Module } from '@nestjs/common'
import { SysUserIdentitySharedModule } from '@walnut-server/identity'
import { AuthSharedModule } from '../shared/shared.module'
import { AuthGoogleService } from './google.service'
import { AuthGoogleStrategy } from './google.strategy'

@Module({
  // P1-10：service 写 email identity（prepareIdentityValue / 加解密哈希）→ 依赖
  // identity 的 shared service；repo 模块是 @Global，shared 模块必须显式 import。
  imports: [AuthSharedModule, SysUserIdentitySharedModule],
  providers: [AuthGoogleService, AuthGoogleStrategy],
  exports: [AuthGoogleService],
})
export class AuthGoogleModule {}
