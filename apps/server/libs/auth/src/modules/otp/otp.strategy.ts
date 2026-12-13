import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'

import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { getRegistrationRealm, Realm } from '@walnut/contract'
import { Strategy } from 'passport-local'
import { resolveClientTransportFacts } from '../client/client-context'
import { digestLogIdentifier } from '../shared/log-privacy'
import { otpType, WALNUT_ADMIN_OTP_STRATEGY } from './const/otp.const'
import { OtpVerifyDTO } from './dto/otp.dto'
import { OtpService } from './otp.service'
import { OtpAbuseService } from './shared/otp-abuse.service'
import { OtpSharedService } from './shared/otp.shared.service'

/**
 * 审计标识摘要（app realm）：`app-otp:<channel>:<sha256 前 12 位>`。
 * admin realm 保持原文（零回归）；验证码 / 标识原文永不落 `sys_log_auth`。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.8
 */
function digestOtpAuditIdentifier(channel: 'sms' | 'email', canonicalIdentifier: string): string {
  const digest = createHash('sha256').update(canonicalIdentifier, 'utf8').digest('hex').slice(0, 12)
  return `app-otp:${channel}:${digest}`
}

@Injectable()
export class OtpStrategy extends PassportStrategy(Strategy, WALNUT_ADMIN_OTP_STRATEGY) {
  private readonly logger = new Logger(OtpStrategy.name)

  constructor(
    private readonly otpService: OtpService,
    private readonly otpSharedService: OtpSharedService,
    private readonly otpAbuseService: OtpAbuseService,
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
    // 限流 / 审计只按载体域（K7a：载体不再自报 realm）；OTP 通道本身服务 admin + app。
    const carrierRealm = getRegistrationRealm(clientContext.clientType)

    // 验证码永不进日志（只打通道 + 标识摘要 —— 邮箱/手机号原文不得落盘）
    this.logger.log(`validate: ${type} - ${digestLogIdentifier(identifier)}`)

    if (!Object.values(otpType).includes(type)) {
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.invalidOtpType' })
    }

    // 发送与验证必须用同一个规范化值（否则缓存键不一致 / 换格式绕过每标识限流）。
    // 非法标识 → 40099（不落缓存、不查库、不建号）。
    const normalized = this.otpService.normalizeIdentifier(type, identifier)

    // app realm 每标识小时级失败锁：重发 → 再猜也绕不过（admin 不新增限制）
    await this.otpAbuseService.assertVerifyAllowed({
      type,
      canonicalIdentifier: normalized,
      realm: carrierRealm,
    })

    // Verify the OTP code
    const codeOk = await this.otpSharedService.verifyCode(type, normalized, verifyCode)

    if (!codeOk) {
      await this.otpAbuseService.recordVerifyFailure({
        type,
        canonicalIdentifier: normalized,
        realm: carrierRealm,
      })
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' })
    }

    await this.otpAbuseService.clearVerifyFailures({
      type,
      canonicalIdentifier: normalized,
      realm: carrierRealm,
    })

    // 审计标识：app realm 只写摘要（计划 §3.8）；admin realm 保持请求原文（零回归）。
    // 拦截器在 handler 之前读取 `request.identifier`，strategy（guard 阶段）写入可见。
    request.identifier =
      carrierRealm === Realm.APP ? digestOtpAuditIdentifier(type, normalized) : identifier

    const deviceId = getWalnutAdminDeviceId(request) ?? ''

    return this.otpService.validateIdentity(
      type,
      normalized,
      request.language,
      deviceId,
      clientContext.clientType,
    )
  }
}
