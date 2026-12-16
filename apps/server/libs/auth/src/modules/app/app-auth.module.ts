import { Module } from '@nestjs/common'
import { AuthClientModule } from '../client/client.module'
import { AuthLoginIntentModule } from '../login-intent/login-intent.module'
import { AppAuthCapabilitiesService } from './app-capabilities.service'

/** app realm 登录（B2 只含能力探测；B4 的账号密码服务并入本模块，不另建真源） */
@Module({
  imports: [AuthClientModule, AuthLoginIntentModule],
  providers: [AppAuthCapabilitiesService],
  exports: [AppAuthCapabilitiesService],
})
export class AppAuthModule {}
