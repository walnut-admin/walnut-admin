import { CacheModule } from '@nestjs/cache-manager'
import { Global, Module } from '@nestjs/common'
import { CacheConfigService } from './cache.config.service'
import { AppTechCacheService } from './cache.service'
import { AppTechCacheAppSettingsService } from './service/appSettings.cache'
import { AppTechCacheAuthzService } from './service/authz.cache'
import { AppTechCacheCronLockService } from './service/cache.cron-lock'
import { AppTechCacheLockService } from './service/cache.lock'
import { AppTechCacheRsaService } from './service/cache.rsa'
import { AppTechCacheCapService } from './service/cap.cache'
import { AppTechCacheCleanupTaskRunnerService } from './service/cleanup-task.runner'
import { AppTechCacheDeviceService } from './service/device.cache'
import { AppTechCacheMfaService } from './service/mfa.cache'
import { AppTechCacheOpaqueService } from './service/opaque.cache'
import { AppTechCachePermissionsService } from './service/permissions.cache'
import { AppTechCacheSignService } from './service/sign.cache'
import { AppTechCacheVerifyCodeService } from './service/verifyCode.cache'

@Global()
@Module({
  imports: [
    CacheModule.registerAsync({
      useClass: CacheConfigService,
      isGlobal: true,
    }),
  ],
  controllers: [],
  providers: [
    AppTechCacheService,
    AppTechCacheAppSettingsService,
    AppTechCacheAuthzService,
    AppTechCachePermissionsService,
    AppTechCacheSignService,
    AppTechCacheRsaService,
    AppTechCacheLockService,
    AppTechCacheVerifyCodeService,
    AppTechCacheMfaService,
    AppTechCacheOpaqueService,
    AppTechCacheCapService,
    AppTechCacheDeviceService,
    AppTechCacheCronLockService,
    AppTechCacheCleanupTaskRunnerService,
  ],
  exports: [
    AppTechCacheService,
    AppTechCacheAppSettingsService,
    AppTechCacheAuthzService,
    AppTechCachePermissionsService,
    AppTechCacheSignService,
    AppTechCacheRsaService,
    AppTechCacheLockService,
    AppTechCacheVerifyCodeService,
    AppTechCacheMfaService,
    AppTechCacheOpaqueService,
    AppTechCacheCapService,
    AppTechCacheDeviceService,
    AppTechCacheCronLockService,
    AppTechCacheCleanupTaskRunnerService,
  ],
})
export class AppTechCacheModule {}
