import { Module } from '@nestjs/common'
import { AppTechRedisModule } from '@walnut-server/cache'
import { SecurityCapService } from './cap.service'
import { SecurityCapSettingService } from './cap.setting.service'

@Module({
  imports: [AppTechRedisModule],
  providers: [SecurityCapService, SecurityCapSettingService],
  exports: [SecurityCapService],
})
export class SecurityCapModule {}
