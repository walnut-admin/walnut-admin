import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'

import { SysUserSharedModule } from '../user/shared/user.shared.module'
import { SysUserDeviceSharedModule } from '../user_device/shared/user_device.shared.module'
import { SysUserMfaEntity } from './entity/user-mfa.entity'
import { SysUserMfaPolicyService } from './mfa.policy.service'
import { SysUserMfaBackupCodesSettingService } from './mfa.setting.service'
import { SysUserMfaHelperService } from './mfa.shared.service'
import { SysUserMfaRepositoryModule } from './repo/user_mfa.repo.module'
import { SysUserMfaTotpService } from './totp/totp.service'
import { SysUserMfaWebauthnService } from './webauthn/webauthn.service'

/**
 * 迁移：Mongo forFeature 摘除，换 PG forFeature（确立的接线形态，不另建 pg.module）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SysUserMfaEntity], WalnutPGConnectionName),
    SysUserSharedModule,
    SysUserDeviceSharedModule,
    SysUserMfaRepositoryModule,
  ],
  // controller 留 app（identity-http.module.ts）
  controllers: [],
  providers: [
    SysUserMfaTotpService,
    SysUserMfaWebauthnService,
    SysUserMfaHelperService,
    SysUserMfaPolicyService,
    SysUserMfaBackupCodesSettingService,
  ],
  exports: [
    SysUserMfaTotpService,
    SysUserMfaWebauthnService,
    SysUserMfaHelperService,
    SysUserMfaPolicyService,
    SysUserMfaBackupCodesSettingService,
  ],
})
export class SysUserMfaModule {}
