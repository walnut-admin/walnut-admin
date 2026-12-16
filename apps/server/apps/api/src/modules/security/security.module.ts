import { Module } from '@nestjs/common'
import { AuthClientModule, MiniAppSignModule } from '@walnut-server/auth'
import { SysSecurityModule } from '@walnut-server/security'
import { SecurityCapController } from './cap/cap.controller'
import { SecurityRsaController } from './rsa/rsa.controller'
import { SecuritySensitiveController } from './sensitive/sensitive.controller'
import { SecuritySignMiniAppController } from './sign/miniapp-sign.controller'
import { SecuritySignController } from './sign/sign.controller'

/**
 * security 域组合根（libs 解耦）。
 *
 * - 数据面在 libs：`SysSecurityModule`（cap / risk / sensitive / sign + 的 rsa）。
 * - controller 留 app（依赖 guard / param decorator / log decorator 与 wire DTO），
 *   按解耦前子模块装载顺序声明（rsa → sign → cap → sensitive），Swagger 路径顺序不变。
 *
 * `SecurityRiskModule` / `SecurityRsaModule` 的 @Global 语义随 lib 聚合保持。
 */
@Module({
  imports: [SysSecurityModule, AuthClientModule, MiniAppSignModule],
  controllers: [
    SecurityRsaController,
    SecuritySignController,
    SecuritySignMiniAppController,
    SecurityCapController,
    SecuritySensitiveController,
  ],
  // APP_GUARD（WalnutAdminGuardCap）在 AppModule 上下文解析 SecurityCapService；
  // 与 AuthModule 转出 SysAuthModule 同款：把数据面导出到 AppModule。
  exports: [SysSecurityModule],
})
export class SecurityModule {}
