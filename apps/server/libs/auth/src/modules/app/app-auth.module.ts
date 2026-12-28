import { Module } from '@nestjs/common'
import { AuthClientModule } from '../client/client.module'
import { AuthLoginIntentModule } from '../login-intent/login-intent.module'
import { AppAuthCapabilitiesService } from './app-capabilities.service'

/** 登录自助能力（只含能力探测；口令能力统一由 OPAQUE 提供，不另建真源） */
@Module({
  imports: [AuthClientModule, AuthLoginIntentModule],
  providers: [AppAuthCapabilitiesService],
  exports: [AppAuthCapabilitiesService],
})
export class AppAuthModule {}
