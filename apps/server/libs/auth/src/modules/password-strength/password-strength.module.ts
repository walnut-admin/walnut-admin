import { Module } from '@nestjs/common'
import { PasswordStrengthService } from './password-strength.service'

/**
 * 口令强度 / 泄露检查（k-anonymity SHA-1 前缀查询）模块。
 * Controller 在 app 的 auth HTTP 组合根；本模块只承载纯服务（无 DB / 无用户状态）。
 */
@Module({
  providers: [PasswordStrengthService],
  exports: [PasswordStrengthService],
})
export class AuthPasswordStrengthModule {}
