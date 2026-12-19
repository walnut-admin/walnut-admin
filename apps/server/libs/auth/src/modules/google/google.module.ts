import { Module } from '@nestjs/common'
import { OAuthLoginModule } from '../oauth/shared/oauth-login.module'
import { AuthGoogleService } from './google.service'
import { AuthGoogleStrategy } from './google.strategy'

@Module({
  // 账号解析/建号/绑定/签发委托共享 OAuthLoginService（同一 system RLS 事务/after-commit 流程）
  imports: [OAuthLoginModule],
  providers: [AuthGoogleService, AuthGoogleStrategy],
  exports: [AuthGoogleService],
})
export class AuthGoogleModule {}
