import type { AppTechCacheSignService } from '@walnut-server/cache'
import type { AppTechCookieService } from '@walnut-server/cookie'
import type { WalnutLockService } from '@walnut-server/lock'
import type { AppTokenService } from '@walnut-server/token'
import { randomBytes } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionInvalidSignature } from '@walnut-server/exceptions/business/auth'
import isNil from 'lodash/isNil.js'
import { secretDigest } from './sign-crypto'

/**
 * v1 / v2 browser-style 的 SIGN_TICKET 生命周期（仅 cookie 载体；native 无 cookie jar 由 caller 跳过）：
 * 缓存命中 → 比对（失配 40112，摘要日志）→ 续签 + 写 cookie；缓存缺失 → 分布式锁 + 双重检查
 * → 生成新 ticket（`randomBytes(16).base64url`）→ 写缓存 + cookie。
 * lock key / 双重检查 / cookie maxAge 与拆分前一致。
 */
export class SignTicketHelper {
  constructor(
    private readonly logger: Logger,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cookieService: AppTechCookieService,
    private readonly lockService: WalnutLockService,
    private readonly tokenService: AppTokenService,
  ) {}

  /**
   * 验证 Sign Ticket（并续签 / 补发 cookie）
   */
  async validate(
    deviceId: string,
    signTicket: string | undefined,
    req: IWalnutAdminExpressRequest,
  ): Promise<void> {
    const cachedSignTicket = await this.cacheSignService.getSignTicketCache(deviceId)

    // 缓存存在 - 快速路径(无锁)
    if (!isNil(cachedSignTicket)) {
      if (!isNil(signTicket) && signTicket !== cachedSignTicket) {
        // signTicket 是会话绑定的凭据（Cookie 值，可被直接回放），error 级日志会落盘
        // —— 同样只打摘要。
        this.logger.error(
          `Sign guard: sign ticket mismatch\n` +
            `  Cookie digest: ${secretDigest(signTicket)}\n` +
            `  Cache digest: ${secretDigest(cachedSignTicket)}`,
        )
        throw new WalnutAdminExceptionInvalidSignature()
      }

      // 续签
      await this.cacheSignService.setSignTicketCache(deviceId, cachedSignTicket)
      this.setSignTicketCookie(req, cachedSignTicket)
      return
    }

    // 缓存不存在 - 加锁路径
    await this.generateSignTicketWithLock(deviceId, req)
  }

  /**
   * 使用分布式锁生成 Sign Ticket
   */
  private async generateSignTicketWithLock(
    deviceId: string,
    req: IWalnutAdminExpressRequest,
  ): Promise<void> {
    const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:SIGN:${deviceId}`

    await this.lockService.runWithLock(lockKey, 3000, async () => {
      // 双重检查
      const doubleCheckTicket = await this.cacheSignService.getSignTicketCache(deviceId)

      if (!isNil(doubleCheckTicket)) {
        this.logger.log(`Sign ticket double cache hit: ${deviceId}`)
        this.setSignTicketCookie(req, doubleCheckTicket)
        return
      }

      // 生成新 ticket
      this.logger.log(`Generating new sign ticket: ${deviceId}`)
      const newTicket = randomBytes(16).toString('base64url')

      await this.cacheSignService.setSignTicketCache(deviceId, newTicket)
      this.setSignTicketCookie(req, newTicket)

      this.logger.log(`Sign ticket created: ${deviceId}`)
    })
  }

  /**
   * 设置 Sign Ticket Cookie
   */
  private setSignTicketCookie(req: IWalnutAdminExpressRequest, ticket: string): void {
    this.cookieService.setResponseCookie(req, [
      {
        key: WalnutAdminConstCookieKeys.SIGN_TICKET,
        value: ticket,
        options: { maxAge: this.tokenService.getAccessTokenExpireSeconds() * 1000 },
      },
    ])
  }
}
