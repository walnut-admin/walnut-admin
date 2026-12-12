import type { Job } from 'bull'
import { Process, Processor } from '@nestjs/bull'
import { Logger } from '@nestjs/common'
import { AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { WalnutAdminConstAppProcess } from '@walnut-server/const/app/process'
import { WalnutAdminConstAppQueue } from '@walnut-server/const/app/queue'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminCommonBasicProcessor } from '@walnut-server/queue'
import { digestLogIdentifier } from '@walnut-server/utils'

import isNil from 'lodash/isNil.js'
import { AliyunSmsService } from './aliyun/aliyun.sms.service'

@Processor(WalnutAdminConstAppQueue.PHONE)
export class AppSmsProcessor extends WalnutAdminCommonBasicProcessor {
  protected override readonly logger = new Logger(this.constructor.name)

  constructor(
    private readonly aliyunSmsService: AliyunSmsService,
    private readonly cacheVerifyCodeService: AppTechCacheVerifyCodeService,
  ) {
    super()
  }

  /**
   * 欢迎短信**显式下线**（没有配置阿里云欢迎模板）。
   * 旧实现是一个只打手机号的 stub —— 功能上等于「承诺了但没发」。这里保留 job 消费入口（避免队列里历史 job 变成 failed），但只记录一条 warn，不发任何短信。
   * 重新上线需要同时补：模板 code、发送实现、产品文案（见 auth.md 的 OTP 小节）。
   */
  @Process(WalnutAdminConstAppProcess.PHONE_WELCOME)
  async JobSendWelcomeTextMessage(job: Job<{ phoneNumber: string }>) {
    this.logger.warn(
      `Welcome SMS is explicitly disabled (no template configured); skipped job ${job.id}`,
    )
  }

  // send verify code text message via Aliyun
  @Process(WalnutAdminConstAppProcess.PHONE_VERIFY)
  async JobSendVerifyCodeTextMessage(
    job: Job<{
      phoneNumber: string
      verifyCode: string
      expireSeconds: number
      userId?: string
      purpose?: string
    }>,
  ) {
    const { phoneNumber, expireSeconds, userId, purpose } = job.data

    try {
      const result = await this.aliyunSmsService.sendVerificationCode({
        phoneNumber,
        templateCode: 'SIGN_IN_OR_SIGN_UP',
        validTime: Math.floor(expireSeconds / 60),
      })

      if (result.success) {
        this.logger.log(`SMS sent to ${digestLogIdentifier(phoneNumber)}, BizId: ${result.BizId}`)

        // Save bizId to cache for later verification（与发码方同作用域）
        if (!isNil(result.BizId)) {
          const cachePurpose = purpose ?? 'login'
          if (isNil(userId) || userId === '') {
            await this.cacheVerifyCodeService.setAliyunSmsBizIdForVisitorCache(
              phoneNumber,
              result.BizId,
              expireSeconds,
              cachePurpose,
            )
          } else {
            await this.cacheVerifyCodeService.setAliyunSmsBizIdForAuthUserCache(
              userId,
              phoneNumber,
              result.BizId,
              expireSeconds,
              cachePurpose,
            )
          }
        }

        return true
      } else {
        throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.sendVerifyCodeError' })
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.logger.error(`SMS send failed: ${err.message}`, err.stack)
      throw new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.sendVerifyCodeError' })
    }
  }
}
