import { Module } from '@nestjs/common'
import { AuthSessionKeyService } from './session-key.service'
import { SecuritySessionKeySettingService } from './session-key.setting.service'

/**
 * 会话 P-256（Sign v3）公钥生命周期：challenge / register / rotate / revoke / status。
 * 依赖的 cache / lock / audit 与 `AuthSessionService` 都是 `@Global` 模块导出，无需额外 imports。
 */
@Module({
  providers: [AuthSessionKeyService, SecuritySessionKeySettingService],
  exports: [AuthSessionKeyService, SecuritySessionKeySettingService],
})
export class AuthSessionKeyModule {}
