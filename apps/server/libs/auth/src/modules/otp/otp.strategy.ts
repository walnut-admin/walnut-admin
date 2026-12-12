import { Injectable, Logger } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'

import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { Strategy } from 'passport-local'
import { resolveClientTransportFacts } from '../client/client-context'
import { digestLogIdentifier } from '../shared/log-privacy'
import { otpType, WALNUT_ADMIN_OTP_STRATEGY } from './const/otp.const'
import { OtpVerifyDTO } from './dto/otp.dto'
import { OtpService } from './otp.service'
import { OtpSharedService } from './shared/otp.shared.service'

@Injectable()
export class OtpStrategy extends PassportStrategy(Strategy, WALNUT_ADMIN_OTP_STRATEGY) {
  private readonly logger = new Logger(OtpStrategy.name)

  constructor(
    private readonly otpService: OtpService,
    private readonly otpSharedService: OtpSharedService,
  ) {
    super({
      passReqToCallback: true,
      usernameField: 'identifier',
      passwordField: 'verifyCode',
    })
  }

  async validate(request: IWalnutAdminExpressRequest, identifier: string, verifyCode: string) {
    const type = (request.body as OtpVerifyDTO).type

    // 端只作为传输事实（realm / clientType 由身份与端点 metadata 决定）；
    // 入口白名单由 RealmGuard 在验码/自动注册之前执行，这里不再手写准入。
    const clientContext = resolveClientTransportFacts(request)

    // 验证码永不进日志（只打通道 + 标识摘要 —— 邮箱/手机号原文不得落盘）
    this.logger.log(`validate: ${type} - ${digestLogIdentifier(identifier)}`)

    if (!Object.values(otpType).includes(type)) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.invalidOtpType' })
    }

    // Set identifier to request for later use
    request.identifier = identifier

    // Verify the OTP code
    const codeOk = await this.otpSharedService.verifyCode(type, identifier, verifyCode)

    if (!codeOk) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    const deviceId = getWalnutAdminDeviceId(request) ?? ''

    return this.otpService.validateIdentity(
      type,
      identifier,
      request.language,
      deviceId,
      clientContext.clientType,
    )
  }
}
