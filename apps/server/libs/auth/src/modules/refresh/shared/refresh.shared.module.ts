import { Module } from '@nestjs/common'
import { SysUserDeviceSharedModule, SysUserSharedModule } from '@walnut-server/identity'
import { AuthClientModule } from '../../client/client.module'
import { AuthSessionModule } from '../../session/session.module'
import { AuthRefreshRepositoryModule } from '../repo/refresh.repo.module'
import { AuthRefreshSharedService } from './refresh.shared.service'

@Module({
  imports: [
    AuthClientModule,
    AuthRefreshRepositoryModule,
    AuthSessionModule,
    SysUserDeviceSharedModule,
    SysUserSharedModule,
  ],
  controllers: [],
  providers: [AuthRefreshSharedService],
  exports: [AuthRefreshSharedService],
})
export class AuthRefreshSharedModule {}
