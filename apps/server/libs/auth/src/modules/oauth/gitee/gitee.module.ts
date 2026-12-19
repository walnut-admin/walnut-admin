import { Module } from '@nestjs/common'
import { OAuthLoginModule } from '../shared/oauth-login.module'
import { OAuthGiteeService } from './gitee.service'
import { OAuthGiteeStrategy } from './gitee.strategy'

@Module({
  imports: [OAuthLoginModule],
  providers: [OAuthGiteeService, OAuthGiteeStrategy],
  exports: [OAuthGiteeService],
})
export class OAuthGiteeModule {}
