import { Module } from '@nestjs/common'
import { AuthRefreshRepositoryModule } from '../refresh/repo/refresh.repo.module'
import { AuthSessionManagementService } from './session-management.service'
import { AuthSessionModule } from './session.module'

@Module({
  imports: [AuthRefreshRepositoryModule, AuthSessionModule],
  providers: [AuthSessionManagementService],
  exports: [AuthSessionManagementService],
})
export class AuthSessionManagementModule {}
