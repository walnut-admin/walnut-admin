import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import { NATIVE_SIGN_HMAC_PATTERN, NATIVE_SIGN_KID_PATTERN } from '@walnut/utils/sign-header'
import { AuthSessionService } from '../session/session.service'

/** 签发结果：signKey 原文只在签发响应里出现一次 */
export interface INativeSignKeyIssued {
  signKey: string
  signKeyId: string
  /** epoch 毫秒 */
  expiresAt: number
}

/**
 * Redis 记录：**不含任何密钥材料**。
 *
 * signKey 由会话根密钥的 SHA-256 派生（`AuthSessionService` 本来就只存
 * `authSessionKeyHash`）；客户端拿到的 `signKey = hex(authSessionKeyHash)`，
 * 服务端验证时从会话记录读回同一份 hash 作为 HMAC key —— 不存明文，也不每次
 * 请求回传密钥。记录只负责 `keyId → user/device/session + 过期` 的绑定与撤销。
 */
export interface INativeSignKeyRecord {
  userId: string
  deviceId: string
  /** 归一化后的 sid（无连字符小写，与 AuthSessionService 同口径） */
  sessionId: string
  /** sha256(signKey)（仅审计/完整性，不参与 HMAC） */
  keyHash: string
  expiresAt: number
}

export interface INativeSignKeyVerifyInput {
  signKeyId: string
  /**
   * 客户端 `X-Sign` 解析出的签名段：hex(HMAC-SHA256(raw, signKey))。
   * 新客户端来自 `X-Sign: v1.<kid>.<hmac>` 的第三段；旧客户端是裸 `X-Sign` 值。
   */
  signature: string
  /** 与客户端逐字节一致的签名原文 */
  raw: string
  userId: string
  deviceId: string
  /** AT claim 的 sid */
  sessionId: string
}

/**
 * native 签名通道描述符（K3 参数化）。
 *
 * K7c 起原生载体只有一个通道：miniapp 与 mobile-app 共用 `NATIVE_SIGN_CHANNEL_MINIAPP`
 * （UA / 算法 / Redis 前缀一致），admin 会话与 app 会话都不改变签名通道。
 * 新增通道只改通道描述符，不改本服务的算法与 Redis 记录形状。缓存前缀必须来自
 * `WalnutAdminConstAppCacheKeys`（受保护键前缀登记在 cache-protected.ts）。
 */
export interface INativeSignChannel {
  /** 通道名（日志 / 诊断；不参与 key 计算） */
  name: string
  /** Redis 键前缀（signKey 记录 / 会话索引共用） */
  cacheKeyPrefix: string
}

function normalizeSessionId(sessionId: string): string {
  return sessionId.replaceAll('-', '').toLowerCase()
}

function hashSignKey(signKey: string): string {
  return createHash('sha256').update(signKey, 'utf8').digest('hex')
}

function timingSafeHexCompare(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false
  }
  try {
    return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'))
  } catch {
    return false
  }
}

/**
 * native per-session 签名密钥（K3 从 `MiniAppSignService` 抽出，**行为不变**）。
 *
 * - `signKey = hex(会话根密钥的 SHA-256)` —— 每个会话唯一、随会话撤销而失效；
 * - Redis 记录只存 keyId → `userId / deviceId / sessionId / expiresAt` 与 keyHash；
 * - `X-Sign = hex(HMAC-SHA256(raw, signKey))`，raw 由 SignGuard 用
 *   `buildSignRaw` + 通道 UA 构造；
 * - 本服务不判断「要不要验签」——那是 `AuthPolicyService` 的 Sign 义务。
 */
export class NativeSignService {
  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly authSessionService: AuthSessionService,
    private readonly channel: INativeSignChannel,
  ) {}

  private recordKey(signKeyId: string): string {
    return `${this.channel.cacheKeyPrefix}:${signKeyId}`
  }

  private sessionIndexKey(sessionId: string, signKeyId: string): string {
    return `${this.channel.cacheKeyPrefix}:SESSION:${normalizeSessionId(sessionId)}:${signKeyId}`
  }

  /**
   * 签发 signKey。key 由会话根密钥的 hash 派生 —— 调用前会话必须已创建。
   * `ttlSeconds` 由调用方取 min(刷新 TTL, 会话绝对上限)；小于 1 时按 1 秒。
   */
  async issue(payload: {
    userId: string
    deviceId: string
    sessionId: string
    ttlSeconds: number
  }): Promise<INativeSignKeyIssued> {
    const sessionKeyHash = await this.authSessionService.getAuthSessionKeyHash(
      payload.userId,
      payload.deviceId,
      payload.sessionId,
    )

    if (sessionKeyHash === null) {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    const signKey = Buffer.from(sessionKeyHash).toString('hex')
    const signKeyId = randomBytes(16).toString('hex')
    const ttl = Math.max(1, Math.floor(payload.ttlSeconds))
    const expiresAt = Date.now() + ttl * 1000
    const sessionId = normalizeSessionId(payload.sessionId)

    const record: INativeSignKeyRecord = {
      userId: payload.userId,
      deviceId: payload.deviceId,
      sessionId,
      keyHash: hashSignKey(signKey),
      expiresAt,
    }

    await this.cacheService.set(this.recordKey(signKeyId), record, { t: 'auth', ttl })
    // 会话索引：换绑 / 显式撤销时按 session 批量删（值只是 keyId，不含密钥）
    await this.cacheService.set(this.sessionIndexKey(sessionId, signKeyId), signKeyId, {
      t: 'auth',
      ttl,
    })

    return { signKey, signKeyId, expiresAt }
  }

  /**
   * 校验 `X-Sign`。失败返回 false（由 SignGuard 统一 40112），不抛异常 ——
   * guard 需要区分「时间戳过期」（40113）与「签名无效」（40112）。
   */
  async verify(input: INativeSignKeyVerifyInput): Promise<boolean> {
    // 格式校验在 service 层兜底（guard 已解析信封，但 service 也被单测 / 其它通道直接调用）：
    // kid 必须是协议安全字符集（防 Redis key 拼接歧义），signature 必须是 64 位 hex。
    if (
      !NATIVE_SIGN_KID_PATTERN.test(input.signKeyId) ||
      !NATIVE_SIGN_HMAC_PATTERN.test(input.signature)
    ) {
      return false
    }

    const record = await this.cacheService.get<INativeSignKeyRecord>(
      this.recordKey(input.signKeyId),
    )

    if (record === null) {
      return false
    }

    if (record.expiresAt <= Date.now()) {
      return false
    }

    const sessionId = normalizeSessionId(input.sessionId)

    if (
      record.userId !== input.userId ||
      record.deviceId !== input.deviceId ||
      record.sessionId !== sessionId
    ) {
      return false
    }

    // 会话根密钥 hash 既是客户端拿到的 signKey，也是服务端 HMAC 的 key
    const sessionKeyHash = await this.authSessionService.getAuthSessionKeyHash(
      input.userId,
      input.deviceId,
      input.sessionId,
    )

    if (sessionKeyHash === null) {
      return false
    }

    const signKey = Buffer.from(sessionKeyHash).toString('hex')
    const expected = createHmac('sha256', signKey).update(input.raw, 'utf8').digest('hex')

    return timingSafeHexCompare(input.signature, expected)
  }

  /** 撤销单个 signKey（重发端点 / 会话终态） */
  async revoke(signKeyId: string, sessionId?: string): Promise<void> {
    await this.cacheService.del(this.recordKey(signKeyId))
    if (sessionId !== undefined) {
      await this.cacheService.del(this.sessionIndexKey(sessionId, signKeyId))
    }
  }

  /** 按会话撤销全部 signKey（换绑手机号 / 解绑微信） */
  async revokeForSession(sessionId: string): Promise<number> {
    const pattern = `${this.channel.cacheKeyPrefix}:SESSION:${normalizeSessionId(sessionId)}:*`
    const keys = await this.cacheService.keysByPattern(pattern)

    for (const cacheKey of keys) {
      const signKeyId = await this.cacheService.get<string>(cacheKey)
      if (typeof signKeyId === 'string' && signKeyId !== '') {
        await this.cacheService.del(this.recordKey(signKeyId))
      }
      await this.cacheService.del(cacheKey)
    }

    return keys.length
  }
}

/** 原生载体通道：miniapp 与 mobile-app 共用（键格式与 K2 一致） */
export const NATIVE_SIGN_CHANNEL_MINIAPP: INativeSignChannel = {
  name: 'miniapp',
  cacheKeyPrefix: WalnutAdminConstAppCacheKeys.SECURITY_SIGN_MINIAPP_KEY,
}
