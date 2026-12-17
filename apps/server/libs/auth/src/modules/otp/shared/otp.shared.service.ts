import type { IIdentityOtpSendContext, IIdentityOtpService } from '@walnut-server/identity'
import type { LocaleType } from '@walnut/contract'

import type { IOtpType } from '../const/otp.const'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'
import { AppMailerService } from '@walnut-server/mailer'
import { AliyunSmsService, AppSmsService } from '@walnut-server/sms'
import { fireAndForget } from '@walnut-server/utils/fire-and-forget'
import { generateVerifyCode } from '@walnut-server/utils/general'
import { normalizeLoginIdentifier } from '@walnut/utils'
import isNil from 'lodash/isNil.js'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { OtpSettingService } from '../otp.setting.service'
import { OtpAbuseService } from './otp-abuse.service'

/**
 * 验证码默认用途。登录链（`OTP /send` + `/verify`）不传 purpose = `login`；
 * 身份绑定/敏感操作由调用方传 `identity:<purpose>`（见 user_identity / sensitive）。
 */
export const OTP_DEFAULT_PURPOSE = 'login'

/** 单枚验证码允许的最大失败次数（达到即删码 + 锁定） */
export const OTP_MAX_VERIFY_ATTEMPTS = 5

@Injectable()
/** implements 是端口绑定的编译期守护（libs/identity 只认端口）。*/
export class OtpSharedService implements IIdentityOtpService {
  private readonly logger = new Logger(OtpSharedService.name)

  constructor(
    private readonly mailerService: AppMailerService,
    private readonly smsService: AppSmsService,
    private readonly settingService: OtpSettingService,
    private readonly cacheVerifyCodeService: AppTechCacheVerifyCodeService,
    private readonly aliyunSmsService: AliyunSmsService,
    private readonly otpAbuseService: OtpAbuseService,
  ) {}

  /**
   * 身份自助发码闸门（check / send-code 共同入口）：
   * - 通道 sendEnable=0 一律 50301（受控关闭，不真正发码）；
   * - 冷却 / 标识小时天 / IP / 设备配额 + 通道日预算（全 realm 统一，不按载荷跳过）；
   * - 调用方必须在判断「目标是否已存在」之前执行，保证已存在 / 新值响应与限流同形。
   */
  async assertIdentitySendAllowed(
    type: IOtpType,
    identifier: string,
    context: IIdentityOtpSendContext = {},
  ): Promise<void> {
    const sendEnabled = await this.settingService.getSendEnabled(type)

    if (!sendEnabled) {
      this.logger.log(`Identity OTP ${type} send is disabled`)
      throw new WalnutAdminExceptionEndPointUnavailable()
    }

    const normalized = normalizeLoginIdentifier(type, identifier)
    const canonicalIdentifier = normalized.ok ? normalized.value : identifier

    await this.otpAbuseService.assertSendAllowed({
      type,
      canonicalIdentifier,
      realm: context.realm ?? 'admin',
      ip: context.ip,
      deviceId: context.deviceId,
    })
    await this.otpAbuseService.consumeDailyBudget(type)
  }

  /**
   * Send OTP verification code via email or SMS
   * 验证码**永不进日志**（只打通道/标识/用途）；缓存键带 purpose；
   * 短信通道的码由阿里云生成（本地不落码），邮件通道本地落码并走原子消费。
   */
  async sendVerifyCode(
    type: IOtpType,
    identifier: string,
    language: LocaleType,
    userId?: string,
    purpose: string = OTP_DEFAULT_PURPOSE,
  ): Promise<boolean> {
    // identifier 是邮箱/手机号，日志只留摘要（不可还原原文）
    this.logger.log(
      `Sending ${type} verify code to identifier(${digestLogIdentifier(identifier)}), purpose: ${purpose}`,
    )

    // Get settings
    const codeFigure = await this.settingService.getVerifyFigure(type)
    const codeTTL = await this.settingService.getVerifyTtl(type)

    // Generate verify code（仅邮件通道使用；短信通道由阿里云生成并校验）
    const code = generateVerifyCode(codeFigure)

    // Send based on type
    if (type === 'email') {
      // WARNING: DO NOT USE AWAIT HERE, IT WILL BLOCK THE RESPONSE
      fireAndForget(
        this.mailerService.sendVerifyCodeEmail(identifier, code, codeTTL, language),
        this.logger,
        'send verify code email',
      )

      if (!isNil(userId)) {
        await this.cacheVerifyCodeService.setVerifyCodeForAuthUserCache(
          userId,
          identifier,
          code,
          codeTTL,
          purpose,
        )
      } else {
        await this.cacheVerifyCodeService.setVerifyCodeForVisitorCache(
          identifier,
          code,
          codeTTL,
          purpose,
        )
      }

      // 发新码 = 新一次挑战：上一枚码的失败计数必须清零，否则 `attempts>=max`
      // 会让新码一出生就被锁（旧实现只在成功校验时清）。
      await this.cacheVerifyCodeService.clearVerifyCodeFailures(userId, identifier, purpose)
    } else {
      // 短信：码由阿里云模板生成；把 userId/purpose 随 job 传给 processor，bizId 按同一
      // 作用域落缓存，验证时才能命中。
      // WARNING: DO NOT USE AWAIT HERE, IT WILL BLOCK THE RESPONSE
      fireAndForget(
        this.smsService.sendVerifyCodeTextMessage(identifier, code, codeTTL, language, {
          userId,
          purpose,
        }),
        this.logger,
        'send verify code sms',
      )

      // 同邮件通道：新码下发即重置上一枚码的失败计数（bizId 由 processor 异步写入）
      await this.cacheVerifyCodeService.clearVerifyCodeFailures(userId, identifier, purpose)
    }

    return true
  }

  /**
   * Verify OTP code
   * - 邮件/本地缓存：原子「比对 + 失败计数 + 命中即删」（同一码只能成功一次，
   * 失败达到 OTP_MAX_VERIFY_ATTEMPTS 即删码锁定）；
   * - 短信/阿里云：bizId 按作用域读取（一次性），失败走同一套计数并在上限时删 bizId。
   */
  async verifyCode(
    type: IOtpType,
    identifier: string,
    code: string,
    userId?: string,
    purpose: string = OTP_DEFAULT_PURPOSE,
  ): Promise<boolean> {
    this.logger.log(
      `Verifying ${type} code for identifier(${digestLogIdentifier(identifier)}), purpose: ${purpose}`,
    )

    const codeTTL = await this.settingService.getVerifyTtl(type)

    if (type === 'sms') {
      const failures = await this.cacheVerifyCodeService.getVerifyCodeFailures(
        userId,
        identifier,
        purpose,
      )

      if (failures >= OTP_MAX_VERIFY_ATTEMPTS) {
        if (isNil(userId)) {
          await this.cacheVerifyCodeService.delAliyunSmsBizIdForVisitorCache(identifier, purpose)
        } else {
          await this.cacheVerifyCodeService.delAliyunSmsBizIdForAuthUserCache(
            userId,
            identifier,
            purpose,
          )
        }
        this.logger.warn(
          `SMS verify locked (attempts=${failures}): identifier(${digestLogIdentifier(identifier)}), purpose=${purpose}`,
        )
        return false
      }

      // Get bizId from cache for precise verification（按 userId/purpose 同作用域）
      const bizId = isNil(userId)
        ? await this.cacheVerifyCodeService.getAliyunSmsBizIdForVisitorCache(identifier, purpose)
        : await this.cacheVerifyCodeService.getAliyunSmsBizIdForAuthUserCache(
            userId,
            identifier,
            purpose,
          )

      if (isNil(bizId)) {
        this.logger.warn(
          `SMS verify rejected: bizId missing, identifier(${digestLogIdentifier(identifier)}), purpose=${purpose}`,
        )
        return false
      }

      const result = await this.aliyunSmsService.verifyCode({
        phoneNumber: identifier,
        code,
        bizId,
      })

      // bizId 只在**成功**或**达到重试上限**时消费。错一次码就删掉 bizId 会让
      // 「一枚错码」作废整次登录（攻击者可用任意错误码制造 DoS）；保留到上限
      // 才能让同一枚短信码在 `OTP_MAX_VERIFY_ATTEMPTS` 内继续可验。
      const consumeBizId = async () => {
        if (isNil(userId)) {
          await this.cacheVerifyCodeService.delAliyunSmsBizIdForVisitorCache(identifier, purpose)
        } else {
          await this.cacheVerifyCodeService.delAliyunSmsBizIdForAuthUserCache(
            userId,
            identifier,
            purpose,
          )
        }
      }

      if (result.success && result.VerifyResult === 'PASS') {
        await consumeBizId()
        await this.cacheVerifyCodeService.clearVerifyCodeFailures(userId, identifier, purpose)
        return true
      }

      const failureStatus = await this.cacheVerifyCodeService.recordVerifyCodeFailure(
        userId,
        identifier,
        codeTTL,
        purpose,
        OTP_MAX_VERIFY_ATTEMPTS,
      )

      if (failureStatus === 'locked') {
        await consumeBizId()
      }

      return false
    }

    // 邮件 / 本地缓存：原子消费
    return this.cacheVerifyCodeService.consumeVerifyCode(
      userId,
      identifier,
      code,
      codeTTL,
      purpose,
      OTP_MAX_VERIFY_ATTEMPTS,
    )
  }

  /**
   * Remove cached verify code（覆盖 visitor 与 user 两种作用域、全部 purpose）
   */
  async removeVerifyCode(identifier: string, userId?: string): Promise<void> {
    await this.cacheVerifyCodeService.clearVerifyCodesForIdentifier(identifier, userId)
  }
}
