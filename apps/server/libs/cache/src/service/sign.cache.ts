import type { IWalnutAdminTokenTtl } from '../token-ttl.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { SIGN_PREAUTH_KEY_TTL_SECONDS } from '@walnut-server/const/app/sign-v3'
import { SIGN_V3_NONCE_TTL_SECONDS } from '@walnut/contract'
import { AppTechCacheService } from '../cache.service'
import { WALNUT_ADMIN_TOKEN_TTL } from '../token-ttl.port'

/**
 * v1 nonce 记录 TTL（秒）：必须 ≥ 2 × `SignGuard` v1 时间戳容差（5 分钟）。
 *
 * v1 时间戳窗口是 `|now - ts| ≤ 5min`：客户端时钟超前时 `ts` 最晚到 `首次到达 + 300s`，
 * 因此该请求最晚可在 `首次到达 + 600s` 仍通过时间戳校验。TTL 若只有 300s，nonce 过期后
 * 请求仍在窗口内 → 可重放。这里取 11 分钟（600s + 1 分钟安全余量），
 * 保证任何被接受签名的 nonce 一定活过它的整个时间戳有效窗口。
 * **仅 v1 使用**；v2 用独立的 `SIGN_V2_NONCE_TTL_SECONDS`（240s）与 `:V2:<kid>:` 命名空间。
 */
export const SIGN_NONCE_TTL_SECONDS = 11 * 60

/**
 * v2 nonce 记录 TTL（秒）：past 120s + future 60s + 60s grace = 240s。
 * 必须 ≥ past + future，保证任何被接受签名的 nonce 活过整个 v2 时间窗（v1 的 660s 不适用 v2）。
 */
export const SIGN_V2_NONCE_TTL_SECONDS = 4 * 60
/** 旧钥丢失重置的限流窗口（秒）：同一 userId + deviceId 每窗口最多 `SIGN_RESET_MAX_ATTEMPTS` 次。 */
export const SIGN_RESET_RATE_WINDOW_SECONDS = 60
export const SIGN_RESET_MAX_ATTEMPTS = 8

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
   * 换钥（force 轮换）成功后清掉旧握手态：旧 aesKey 立即失效、旧 sign ticket 作废。
   * 调用方（`SecuritySignService.initial`）先 `setRsaPubKeyCache` 再清这两项；新客户端随后的
   * `/sign/aes-key` 会拿到新 aesKey（被新公钥包裹），下一次签名请求会重签 ticket。
   * 不做这一步，旧 aesKey / 旧 ticket 在换钥后仍然有效 —— 换钥就只是换了解密目标。
   */
  async resetSignHandshakeState(deviceId: string) {
    await this.cacheService.del(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`)
    await this.cacheService.del(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${deviceId}`)
  }

  /**
   * 旧钥丢失重置的限流计数（原子 INCR + 首次设 TTL）。键按 userId + deviceId 隔离：
   * 一个账号在一台设备上短时间反复 reset 才计数；跨设备 / 跨账号各自独立。
   * 只存计数，不存凭据 / 验证码。
   */
  async increaseSignResetAttempts(userId: string, deviceId: string): Promise<number> {
    return this.cacheService.incr(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_RESET_ATTEMPTS}:${userId}:${deviceId}`,
      SIGN_RESET_RATE_WINDOW_SECONDS,
    )
  }

  /**
   * 请求签名握手 PoP 挑战：短 TTL 的一次性记录。
   * 消费必须原子（`GETDEL`）——「先读后删」并发两次 `sign/initial` 会双放行同一 challenge。
   */
  async setSignInitialChallenge<T>(
    challengeId: string,
    payload: T,
    ttlSeconds: number,
  ): Promise<void> {
    await this.cacheService.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_INITIAL_CHALLENGE}:${challengeId}`,
      payload,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: ttlSeconds },
    )
  }

  async takeSignInitialChallenge<T>(challengeId: string): Promise<T | null> {
    return this.cacheService.take<T>(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_INITIAL_CHALLENGE}:${challengeId}`,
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

  /**
   * v2 nonce 一次性记录：与 v1 **命名空间隔离**（`SECURITY:SIGN:NONCE:V2:<kid>:<nonce>`），
   * TTL 独立 240s（不继承 v1 660s）。原子 `SET NX EX`：并发同 kid+nonce 只有一路成功。
   * 同一 nonce 在不同 kid / v1 下互不冲突（跨版本 / 跨 epoch 重放不会误挡合法请求）；
   * 同 kid 重放被拒。与 R2 challenge cache（`SECURITY:SIGN:INITIAL_CHALLENGE:*`）无关。
   */
  async setNonceCacheV2(kid: string, nonce: string): Promise<boolean> {
    this.logger.debug(`set v2 nonce cache, kid: ${kid}, nonce: ${nonce}`)
    return this.cacheService.setIfAbsent(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:${kid}:${nonce}`,
      1,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_V2_NONCE_TTL_SECONDS },
    )
  }

  /**
   * v3 nonce 一次性记录：与 v1 / v2 **命名空间隔离**（`SECURITY:SIGN:NONCE:V3:<kid>:<nonce>`），
   * TTL 240s（`SIGN_V3_NONCE_TTL_SECONDS`）。**只在 ECDSA 验签通过后**调用原子 `SET NX EX`：
   * 并发同 kid+nonce 只放行先到者，后到者 40126 `nonce_replay`；无效签名 / 越窗不写 nonce。
   */
  async setNonceCacheV3(kid: string, nonce: string): Promise<boolean> {
    this.logger.debug(`set v3 nonce cache, kid: ${kid}, nonce: ${nonce}`)
    return this.cacheService.setIfAbsent(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V3:${kid}:${nonce}`,
      1,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_V3_NONCE_TTL_SECONDS },
    )
  }

  /**
   * 会话 P-256 登记 / 轮换的一次性 PoP challenge（`SECURITY:SESSION_KEY:CHALLENGE:<challengeId>`，
   * TTL 120s；与 R2-B 设备 RSA challenge 的键完全隔离）。消费必须 `GETDEL`（`takeSessionKeyChallenge`）。
   */
  async setSessionKeyChallenge<T>(
    challengeId: string,
    payload: T,
    ttlSeconds: number,
  ): Promise<void> {
    await this.cacheService.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SESSION_KEY_CHALLENGE}:${challengeId}`,
      payload,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: ttlSeconds },
    )
  }

  async takeSessionKeyChallenge<T>(challengeId: string): Promise<T | null> {
    return this.cacheService.take<T>(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SESSION_KEY_CHALLENGE}:${challengeId}`,
    )
  }

  /**
   * pre-auth v3-pre nonce 一次性记录：独立命名空间 `SECURITY:SIGN:NONCE:V3P:<kid>:<nonce>`，TTL 240s。
   * 只在 ECDSA 验签通过后 `SET NX EX`；重放 / 并发后到者返回 false（40126 `preauth_nonce_replay`）。
   */
  async setNonceCacheV3Pre(kid: string, nonce: string): Promise<boolean> {
    this.logger.debug(`set v3-pre nonce cache, kid: ${kid}, nonce: ${nonce}`)
    return this.cacheService.setIfAbsent(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V3P:${kid}:${nonce}`,
      1,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_V3_NONCE_TTL_SECONDS },
    )
  }

  /**
   * 设备级 pre-auth P-256 公钥（`pk1-`）：30 天固定 TTL（与设备 RSA 对齐，不滑动）；
   * 换 RSA / R2-B reset 时由 `delPreAuthKeyCache` 清除。
   */
  async setPreAuthKeyCache<T>(deviceId: string, payload: T): Promise<void> {
    await this.cacheService.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_PREAUTH_KEY}:${deviceId}`,
      payload,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_PREAUTH_KEY_TTL_SECONDS },
    )
  }

  async getPreAuthKeyCache<T>(deviceId: string): Promise<T | null> {
    return this.cacheService.get<T>(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_PREAUTH_KEY}:${deviceId}`,
    )
  }

  async delPreAuthKeyCache(deviceId: string): Promise<void> {
    await this.cacheService.del(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_PREAUTH_KEY}:${deviceId}`,
    )
  }
}
