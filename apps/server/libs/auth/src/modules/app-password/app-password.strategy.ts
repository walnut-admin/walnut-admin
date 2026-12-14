import { Injectable, Logger } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { Strategy } from 'passport-local'
import { resolveClientTransportFacts } from '../client/client-context'
import { otpType } from '../otp/const/otp.const'
import { digestLogIdentifier } from '../shared/log-privacy'
import { digestAppPasswordAuditIdentifier } from './app-password.const'
import { AppPasswordLoginDTO } from './app-password.dto'
import { AppPasswordService } from './app-password.service'

export const WALNUT_ADMIN_APP_PASSWORD_STRATEGY = 'walnut-admin-app-password'

/**
 * app realm 手机/邮箱 + 口令登录的 passport strategy（B4）。
 *
 * - 只消费声明端（`x-client-type`）作为传输事实；入口白名单由 RealmGuard 的
 *   `@RequireRealm/@RequireClientType` 在 strategy 之前执行；
 * - 审计标识在 KDF 之前写入 `request.identifier`（拦截器在 handler 前快照）；
 *   app realm 只写摘要，手机号/邮箱/口令原文永不落盘；
 * - 失败统一 40103；失败计数由 service 在 KDF 之前执行。
 */
@Injectable()
export class AppPasswordStrategy extends PassportStrategy(
  Strategy,
  WALNUT_ADMIN_APP_PASSWORD_STRATEGY,
) {
  private readonly logger = new Logger(AppPasswordStrategy.name)

  constructor(private readonly appPasswordService: AppPasswordService) {
    super({
      passReqToCallback: true,
      usernameField: 'identifier',
      passwordField: 'password',
    })
  }

  async validate(request: IWalnutAdminExpressRequest, identifier: string, password: string) {
    const type = (request.body as AppPasswordLoginDTO).type

    // 审计摘要先落（即使 type / 标识非法，也不把原文写进 sys_log_auth）
    request.identifier = digestAppPasswordAuditIdentifier(String(identifier ?? ''))

    this.logger.log(`validate: ${String(type)} - ${digestLogIdentifier(identifier ?? '')}`)

    if (!Object.values(otpType).includes(type)) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.invalidOtpType' })
    }

    const clientContext = resolveClientTransportFacts(request)
    const normalized = this.appPasswordService.normalizeIdentifier(type, identifier)

    request.identifier = digestAppPasswordAuditIdentifier(normalized)

    const deviceId = getWalnutAdminDeviceId(request)

    return this.appPasswordService.validateLogin({
      type,
      identifier: normalized,
      password,
      deviceId: deviceId ?? '',
      ip: request.realIp ?? '',
      clientType: clientContext.clientType,
    })
  }
}
