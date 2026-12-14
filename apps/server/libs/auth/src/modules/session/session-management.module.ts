import { Module } from '@nestjs/common'
import { AuthRefreshRepositoryModule } from '../refresh/repo/refresh.repo.module'
import { AuthSessionManagementService } from './session-management.service'
import { AuthOrphanSessionPurgeService } from './session-orphan.purge.service'
import { AuthSessionModule } from './session.module'

@Module({
  imports: [AuthRefreshRepositoryModule, AuthSessionModule],
  providers: [AuthSessionManagementService, AuthOrphanSessionPurgeService],
  exports: [AuthSessionManagementService, AuthOrphanSessionPurgeService],
})
export class AuthSessionManagementModule {}
