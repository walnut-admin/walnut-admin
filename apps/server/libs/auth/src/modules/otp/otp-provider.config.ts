import type { ConfigService } from '@nestjs/config'
import type { IOtpType } from '@walnut/contract/identity'

/**
 * OTP 供应商凭据是否就绪（只看存在性，不回值、不读模板配置）。
 * 唯一真源：真实 `/auth/capabilities` 与 Policy Center `simulate(capabilities:true)` 共用；
 * 缺凭据 / 未注入 ConfigService 一律 false（fail-closed，F-06）。
 */
export function isOtpProviderConfigured(
  configService: Pick<ConfigService, 'get'> | undefined,
  type: IOtpType,
): boolean {
  if (configService === undefined) return false

  if (type === 'sms') {
    const id = configService.get<string>('vendor.ali.OSS.id')
    const secret = configService.get<string>('vendor.ali.OSS.secret')
    return (
      typeof id === 'string' &&
      id.trim() !== '' &&
      typeof secret === 'string' &&
      secret.trim() !== ''
    )
  }

  const host = configService.get<string>('email.host')
  const user = configService.get<string>('email.auth.user')
  const from = configService.get<string>('email.defaults.from.address')

  return (
    typeof host === 'string' &&
    host.trim() !== '' &&
    typeof user === 'string' &&
    user.trim() !== '' &&
    typeof from === 'string' &&
    from.trim() !== ''
  )
}
