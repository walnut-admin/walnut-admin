import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { PasswordStrengthService } from '@walnut-server/auth'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger/response.decorator'
import {
  Public,
  WalnutAdminGuardCapFree,
  WalnutAdminGuardDeviceFree,
  WalnutAdminGuardSignFree,
} from '@walnut-server/guards'
import { AuthRoutes } from '@walnut/contract'
import {
  PasswordStrengthCheckRequestDTO,
  PasswordStrengthCheckResultDTO,
} from './password-strength.dto'

/**
 * 口令强度 / 泄露检查（k-anonymity）：公开只读、无用户状态、不校验 / 签发凭据。
 * 客户端只发送 5 位 SHA-1 前缀，服务端只回匹配后缀 + 计数；不落库、不写用户标识。
 * 路由在 `risk.sensitivity.ts` 显式登记为 fail-open（advisory）。
 */
@Controller(AuthRoutes.PASSWORD)
@ApiTags('auth/password')
export class PasswordStrengthController {
  constructor(private readonly passwordStrengthService: PasswordStrengthService) {}

  @Post('strength/check')
  @HttpCode(HttpStatus.OK)
  @WalnutAdminGuardSignFree()
  @WalnutAdminGuardCapFree()
  @WalnutAdminGuardDeviceFree()
  @ApiWalnutOkResponse({
    description: 'Password strength / breach check by SHA-1 prefix (k-anonymity)',
    DTO: PasswordStrengthCheckResultDTO,
  })
  @Public({
    reason:
      'password strength k-anonymity probe: accepts only a 5-char SHA-1 prefix and returns matching suffixes/counts',
  })
  async check(@Body() dto: PasswordStrengthCheckRequestDTO) {
    const result = await this.passwordStrengthService.check(dto.prefix)
    return new PasswordStrengthCheckResultDTO({
      prefix: result.prefix,
      entries: result.entries.map((entry) => ({
        suffix: entry.suffix,
        count: entry.count,
      })),
    })
  }
}
