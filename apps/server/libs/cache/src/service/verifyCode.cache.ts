import { Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { digestLogIdentifier } from '@walnut-server/utils'
import { AppTechCacheService } from '../cache.service'

/**
 * 验证码缓存（安全闭环）。
 * 键一律带 **purpose** 维度：登录、身份绑定（login/security）、敏感操作各用各的码，为 A 用途发的码不能消费到 B 用途（旧实现只有 `userId/visitor + identifier`，跨用途可重放）。
 * 作用域：
 * 匿名登录：`AUTH:VERIFY_CODE:visitor:<purpose>:<identifier>`
 * 登录态自助（身份绑定/敏感操作）：`AUTH:VERIFY_CODE:<userId>:<purpose>:<identifier>`
 * 失败计数：`AUTH:VERIFY_CODE:ATTEMPT:<scope>...`（纯整数，带 TTL）
 * 阿里云短信 BizId：`AUTH:VERIFY_CODE:ALIYUN:BIZID:<scope>...`
 * 验证码**绝不进日志**：本文件所有 debug 日志只打 scope/identifier/purpose 与结果，不打 code/bizId 明文（旧实现把 code 拼进 debug 串，等于把爆破面搬进日志）。
 */
@Injectable()
export class AppTechCacheVerifyCodeService {
  private readonly logger = new Logger(AppTechCacheVerifyCodeService.name)

  constructor(private readonly cacheService: AppTechCacheService) {}

  private readonly scopeOf = (userId: string | undefined, purpose: string) =>
    userId === undefined ? `visitor:${purpose}` : `${userId}:${purpose}`

  private readonly codeKey = (scope: string, identifier: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:${scope}:${identifier}`

  private readonly attemptKey = (scope: string, identifier: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:ATTEMPT:${scope}:${identifier}`

  private readonly bizIdKey = (scope: string, identifier: string) =>
    `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:ALIYUN:BIZID:${scope}:${identifier}`

  async setVerifyCodeForAuthUserCache(
    userId: string,
    identifier: string,
    verifyCode: number,
    ttl: number,
    purpose = 'login',
  ) {
    this.logger.debug(
      `set verify code for auth user, userId: ${userId}, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}, ttl: ${ttl}`,
    )
    await this.cacheService.set(
      this.codeKey(this.scopeOf(userId, purpose), identifier),
      verifyCode,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl },
    )
  }

  async getVerifyCodeForAuthUserCache(userId: string, identifier: string, purpose = 'login') {
    this.logger.debug(
      `get verify code for auth user, userId: ${userId}, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}`,
    )
    return this.cacheService.get<string>(this.codeKey(this.scopeOf(userId, purpose), identifier))
  }

  async delVerifyCodeForAuthUserCache(userId: string, identifier: string, purpose = 'login') {
    this.logger.debug(
      `del verify code for auth user, userId: ${userId}, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}`,
    )
    await this.cacheService.del(this.codeKey(this.scopeOf(userId, purpose), identifier))
  }

  async setVerifyCodeForVisitorCache(
    identifier: string,
    verifyCode: number,
    ttl: number,
    purpose = 'login',
  ) {
    this.logger.debug(
      `set verify code for visitor, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}, ttl: ${ttl}`,
    )
    await this.cacheService.set(
      this.codeKey(this.scopeOf(undefined, purpose), identifier),
      verifyCode,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl },
    )
  }

  async getVerifyCodeForVisitorCache(identifier: string, purpose = 'login') {
    this.logger.debug(
      `get verify code for visitor, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}`,
    )
    return this.cacheService.get<string>(this.codeKey(this.scopeOf(undefined, purpose), identifier))
  }

  async delVerifyCodeForVisitorCache(identifier: string, purpose = 'login') {
    this.logger.debug(
      `del verify code for visitor, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}`,
    )
    await this.cacheService.del(this.codeKey(this.scopeOf(undefined, purpose), identifier))
  }

  /**
   * 原子「比对 + 失败计数 + 命中即删」。
   *
   * @returns true = 本次校验成功且码已消费；false = 不存在/不匹配/已锁定
   */
  async consumeVerifyCode(
    userId: string | undefined,
    identifier: string,
    verifyCode: string,
    codeTtl: number,
    purpose = 'login',
    maxAttempts = 5,
  ): Promise<boolean> {
    const scope = this.scopeOf(userId, purpose)
    const status = await this.cacheService.takeIfValueWithAttempts(
      this.codeKey(scope, identifier),
      verifyCode,
      {
        attemptsKey: this.attemptKey(scope, identifier),
        maxAttempts,
        ttl: codeTtl,
      },
    )

    this.logger.log(
      `verify code consumed: identifier=${digestLogIdentifier(identifier)}, purpose=${purpose}, scope=${userId === undefined ? 'visitor' : 'user'}, status=${status}`,
    )

    return status === 'ok'
  }

  /**
   * 阿里云短信通道的失败计数（码由阿里云生成，无法本地比对）：
   * 每次失败 +1，达到上限即视为锁定（调用方同时删 bizId）。
   */
  async recordVerifyCodeFailure(
    userId: string | undefined,
    identifier: string,
    codeTtl: number,
    purpose = 'login',
    maxAttempts = 5,
  ): Promise<'ok' | 'locked'> {
    const scope = this.scopeOf(userId, purpose)
    const attempts = await this.cacheService.incr(
      this.attemptKey(scope, identifier),
      Math.max(codeTtl, 60),
    )

    if (attempts >= maxAttempts) {
      await this.cacheService.del(this.codeKey(scope, identifier))
      this.logger.warn(
        `verify code locked after ${attempts} failed attempts: identifier=${digestLogIdentifier(identifier)}, purpose=${purpose}`,
      )
      return 'locked'
    }

    return 'ok'
  }

  async getVerifyCodeFailures(
    userId: string | undefined,
    identifier: string,
    purpose = 'login',
  ): Promise<number> {
    return this.cacheService.getNumber(this.attemptKey(this.scopeOf(userId, purpose), identifier))
  }

  async clearVerifyCodeFailures(userId: string | undefined, identifier: string, purpose = 'login') {
    await this.cacheService.del(this.attemptKey(this.scopeOf(userId, purpose), identifier))
  }

  /**
   * 清掉某 identifier 在**全部用途**下的验证码与失败计数。
   * 覆盖两种作用域：匿名 visitor 与登录态 user（旧 `removeVerifyCode` 只删 visitor 键，auth-user 键没有任何删除调用方）。传 userId 时只清该用户 + visitor；
   * 不传则按 identifier 清 visitor。
   */
  async clearVerifyCodesForIdentifier(identifier: string, userId?: string) {
    const patterns = [
      `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:visitor:*:${identifier}`,
      `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:ATTEMPT:visitor:*:${identifier}`,
    ]

    if (userId !== undefined) {
      patterns.push(
        `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:${userId}:*:${identifier}`,
        `${WalnutAdminConstAppCacheKeys.AUTH_VERIFY_CODE}:ATTEMPT:${userId}:*:${identifier}`,
      )
    }

    for (const pattern of patterns) {
      await this.cacheService.delByPattern(pattern)
    }
  }

  // ─── 阿里云短信 BizId（按 purpose 隔离） ──────────────────────────────────────

  async setAliyunSmsBizIdForVisitorCache(
    identifier: string,
    bizId: string,
    ttl: number,
    purpose = 'login',
  ) {
    this.logger.debug(
      `set aliyun sms bizId for visitor, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}, ttl: ${ttl}`,
    )
    await this.cacheService.set(
      this.bizIdKey(this.scopeOf(undefined, purpose), identifier),
      bizId,
      {
        t: WalnutAdminConstAppCacheType.AUTH,
        ttl,
      },
    )
  }

  async getAliyunSmsBizIdForVisitorCache(identifier: string, purpose = 'login') {
    this.logger.debug(
      `get aliyun sms bizId for visitor, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}`,
    )
    return this.cacheService.get<string>(
      this.bizIdKey(this.scopeOf(undefined, purpose), identifier),
    )
  }

  async delAliyunSmsBizIdForVisitorCache(identifier: string, purpose = 'login') {
    this.logger.debug(
      `del aliyun sms bizId for visitor, identifier: ${digestLogIdentifier(identifier)}, purpose: ${purpose}`,
    )
    await this.cacheService.del(this.bizIdKey(this.scopeOf(undefined, purpose), identifier))
  }

  async setAliyunSmsBizIdForAuthUserCache(
    userId: string,
    identifier: string,
    bizId: string,
    ttl: number,
    purpose = 'login',
  ) {
    await this.cacheService.set(this.bizIdKey(this.scopeOf(userId, purpose), identifier), bizId, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl,
    })
  }

  async getAliyunSmsBizIdForAuthUserCache(userId: string, identifier: string, purpose = 'login') {
    return this.cacheService.get<string>(this.bizIdKey(this.scopeOf(userId, purpose), identifier))
  }

  async delAliyunSmsBizIdForAuthUserCache(userId: string, identifier: string, purpose = 'login') {
    await this.cacheService.del(this.bizIdKey(this.scopeOf(userId, purpose), identifier))
  }
}
