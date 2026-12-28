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
 * v2 nonce 记录 TTL（秒）：past 120s + future 60s + 60s grace = 240s。
 * 必须 ≥ past + future，保证任何被接受签名的 nonce 活过整个 v2 时间窗。
 * v2 是 v3 全量前唯一回退版本；v1 的 660s nonce 记录已随 v1 验签路径删除。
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

  async setAesKeyCache(deviceId: string, payload: string) {
    // payload 是浏览器签名用的会话密钥（HMAC key / HKDF salt）：不进日志，只记长度。
    this.logger.debug(`set aes key cache, deviceId: ${deviceId}, payload length: ${payload.length}`)
    // TTL 对齐 refresh token（而不是 AT）：客户端在整个会话期间缓存同一 aesKey，AT 过期 / 刷新
    // 不会重新握手；若缓存随 AT 一起过期，带 sk1- 的请求验签虽通过，却无法派生 kResp 签响应，
    // 客户端会对成功壳 fail-closed（40099）。活跃会话由 getAesKeyCache 读续期，可覆盖滑动 RT。
    await this.cacheService.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`,
      payload,
      {
        t: WalnutAdminConstAppCacheType.AUTH,
        ttl: this.tokenService.getRefreshTokenExpireSeconds(),
      },
    )
  }

  async getAesKeyCache(deviceId: string) {
    this.logger.debug(`get aes key cache, deviceId: ${deviceId}`)
    const key = `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`
    const cached = await this.cacheService.get<string>(key)
    if (cached !== null && cached !== undefined) {
      try {
        await this.cacheService.expire(key, this.tokenService.getRefreshTokenExpireSeconds())
      } catch {
        // 续期失败不阻断读取：本次仍需返回缓存值；TTL 到期后由重新握手恢复。
      }
    }
    return cached
  }

  /**
   * 换钥（force 轮换）成功后清掉旧握手态：旧 aesKey 立即失效。
   * 调用方（`SecuritySignService.initial`）先 `setRsaPubKeyCache` 再清这一项；新客户端随后的
   * `/sign/aes-key` 会拿到新 aesKey（被新公钥包裹）。
   * 不做这一步，旧 aesKey 在换钥后仍然有效 —— 换钥就只是换了解密目标。
   */
  async resetSignHandshakeState(deviceId: string) {
    await this.cacheService.del(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${deviceId}`)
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
   * v2 nonce 一次性记录：`SECURITY:SIGN:NONCE:V2:<kid>:<nonce>`，TTL 240s。
   * 原子 `SET NX EX`：并发同 kid+nonce 只有一路成功；同一 nonce 在不同 kid 下互不冲突
   * （跨 epoch 重放不会误挡合法请求）；同 kid 重放被拒。与 R2 challenge cache
   * （`SECURITY:SIGN:INITIAL_CHALLENGE:*`）无关。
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
   * v3 nonce 一次性记录：与 v2 **命名空间隔离**（`SECURITY:SIGN:NONCE:V3:<kid>:<nonce>`），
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
