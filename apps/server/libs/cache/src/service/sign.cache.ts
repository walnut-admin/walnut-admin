import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'

/**
 * nonce 记录 TTL（秒）：必须 ≥ 2 × `SignGuard` 时间戳容差（5 分钟）。
 *
 * 时间戳窗口是 `|now - ts| ≤ 5min`：客户端时钟超前时 `ts` 最晚到 `首次到达 + 300s`，
 * 因此该请求最晚可在 `首次到达 + 600s` 仍通过时间戳校验。TTL 若只有 300s，nonce 过期后
 * 请求仍在窗口内 → 可重放。这里取 11 分钟（600s + 1 分钟安全余量），
 * 保证任何被接受签名的 nonce 一定活过它的整个时间戳有效窗口。
 */
export const SIGN_NONCE_TTL_SECONDS = 11 * 60

@Injectable()
export class AppTechCacheSignService {
  private readonly logger = new Logger(AppTechCacheSignService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    @Inject(WALNUT_ADMIN_TOKEN_TTL) private readonly tokenService: IWalnutAdminTokenTtl,
  ) {}

  async setSignTicketCache(deviceId: string, payload: string) {
    // sign ticket 是会话绑定的 Cookie 凭据：payload 不进日志，只记长度便于排障。
    this.logger.debug(
      `set sign ticket cache, deviceId: ${deviceId}, payload length: ${payload.length}`,
    )
    await this.cacheService.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${deviceId}`,
      payload,
      {
        t: WalnutAdminConstAppCacheType.AUTH,
        ttl: this.tokenService.getAccessTokenExpireSeconds(),
      },
    )
  }

  async getSignTicketCache(deviceId: string) {
    this.logger.debug(`get sign ticket cache, deviceId: ${deviceId}`)
    return this.cacheService.get<string>(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${deviceId}`,
    )
  }

  async setAesKeyCache(deviceId: string, payload: string) {
    // payload 是浏览器签名用的会话密钥（HMAC key / HKDF salt）：不进日志，只记长度。
    this.logger.debug(`set aes key cache, deviceId: ${deviceId}, payload length: ${payload.length}`)
    await this.cacheService.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`,
      payload,
      {
        t: WalnutAdminConstAppCacheType.AUTH,
        ttl: this.tokenService.getAccessTokenExpireSeconds(),
      },
    )
  }

  async getAesKeyCache(deviceId: string) {
    this.logger.debug(`get aes key cache, deviceId: ${deviceId}`)
    return this.cacheService.get<string>(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`,
    )
  }

  /**
   * nonce 一次性记录改为原子 `SET NX EX` —— 返回 false 即该 nonce
   * 已被使用（并发同 nonce 只有一路能写入）。
   * TTL 必须覆盖「未来时间戳的剩余有效窗口」：见 `SIGN_NONCE_TTL_SECONDS`（11 分钟）。
   */
  async setNonceCache(nonce: string): Promise<boolean> {
    this.logger.debug(`set nonce cache, nonce: ${nonce}`)
    return this.cacheService.setIfAbsent(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${nonce}`,
      1,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_NONCE_TTL_SECONDS },
    )
  }

  async getNonceCache(nonce: string) {
    this.logger.debug(`get nonce cache, nonce: ${nonce}`)
    return this.cacheService.get<string>(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${nonce}`,
    )
  }
}
