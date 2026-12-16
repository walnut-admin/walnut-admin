import { Module } from '@nestjs/common'
import { OAuthLoginModule } from '../shared/oauth-login.module'
import { OAuthGitHubService } from './github.service'
import { OAuthGitHubStrategy } from './github.strategy'

@Module({
  imports: [OAuthLoginModule],
  providers: [OAuthGitHubService, OAuthGitHubStrategy],
  exports: [OAuthGitHubService],
})
export class OAuthGitHubModule {}
