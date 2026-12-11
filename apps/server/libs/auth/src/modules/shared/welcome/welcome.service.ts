import type { LocaleType } from '@walnut/contract'
import type { IOtpType } from '../../otp/const/otp.const'
import { Injectable, Logger } from '@nestjs/common'
import { AppMailerService } from '@walnut-server/mailer'
import { digestLogIdentifier } from '../log-privacy'

@Injectable()
export class SharedWelcomeService {
  private readonly logger = new Logger(SharedWelcomeService.name)

  constructor(private readonly mailerService: AppMailerService) {}

  /**
   * @description send welcome message to user by type (email/sms)
   *
   * P0-7：欢迎短信**显式下线**（无阿里云欢迎模板；旧实现是只打日志的 stub）。
   * 保留调用点与 job 名，避免登录链出现分支差异；重新上线时在 sms 侧补模板与实现。
   */
  async sendWelcomeByType(type: IOtpType, identifier: string, language: LocaleType) {
    if (type === 'email') {
      const res = await this.mailerService.sendWelcomeEmail(identifier, language)
      // P3（安全复审）：邮箱只留摘要，不打原文
      this.logger.log(
        `send welcome email to identifier(${digestLogIdentifier(identifier)}) result: ${res}`,
      )
    } else if (type === 'sms') {
      this.logger.warn(
        `Welcome SMS is explicitly disabled (no template configured); skip welcome sms for identifier(${digestLogIdentifier(identifier)})`,
      )
    }
  }
}
