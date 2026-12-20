import type { IWalnutAdminAuthSessionRevokedEvent } from '@walnut-server/const/app/event'
import type {
  IWalnutAdminClientType,
  IWalnutAdminConstSessionKeyRecordState,
  IWalnutAdminConstSessionKeyState,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { Buffer } from 'node:buffer'
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WalnutAdminConstCryptoHKDFInfo } from '@walnut-server/const/app/setting'
import { WalnutAdminExceptionSessionAbsoluteExpired } from '@walnut-server/exceptions/business/auth'
import { AuthEventBusService } from '@walnut-server/observability'
import { AppTokenService } from '@walnut-server/token'
import isNil from 'lodash/isNil.js'

/**
 * Auth Session 存储结构
 * 生产环境必须使用 Redis 并启用持久化
 */
export interface AuthSession {
  /**
   * Session Key 的 SHA-256 哈希值（32 字节 Buffer）
   * 为什么存储 hash 而不是明文？
   * 1. 即使 Redis 被入侵，攻击者也无法恢复原始 session key
   * 2. 符合 "密钥派生" 原则：高熵密钥 -> 派生多个子密钥
   * 3. 使用 timingSafeEqual 防止时序攻击
   */
  authSessionKeyHash: Buffer

  /**
   * 会话归属的账号域 / 端类型（登录时写入；JWT strategy 与 AT claims 比对）。
   * 旧会话没有这两个字段（滚动升级窗口），按 admin / admin-web 兼容。
   */
  realm?: IWalnutAdminRealm
  clientType?: IWalnutAdminClientType

  /**
   * 可选：会话元数据
   */
  createdAt?: number
  lastAccessAt?: number
  /** 绝对过期时间戳（ms）；TTL 滑动不能越过它 */
  absoluteExpiresAt?: number

  /**
   * Sign v3 会话 P-256 公钥登记（可选；旧会话缺省 = state 'none'）。
   * 与 `authSessionKeyHash` co-locate：所有会话撤销 / 过期 / 孤儿清理删除整条记录时，
   * 公钥随之失效，无需额外的撤销钩子；**不建 DB 表、不做 DB 迁移**。
   * 只存公钥（SPKI）与指纹，不存私钥；`sid ↔ kid ↔ SPKI` 仅在本会话内有效。
   */
  sessionKeys?: IWalnutAuthSessionKeys
}

/** 单条会话公钥记录（active 当前签名钥；retiring = rotate 后宽限期内的旧钥）。 */
export interface IWalnutAuthSessionKeyRecord {
  /** `sk1-` + base64url(SHA-256(SPKI DER)[0..12])，由服务端从 SPKI 重算校验。 */
  kid: string
  /** 唯一允许 ES256；验签时只使用记录里的 alg，不信任请求自报。 */
  alg: 'ES256'
  /** base64url(SPKI DER)（P-256 通常 91 字节）。公钥非秘密，不入日志 / 审计。 */
  spki: string
  /** sha256(SPKI DER) 64 位小写 hex。 */
  fp: string
  state: IWalnutAdminConstSessionKeyRecordState
  createdAt: number
  /** retiring 旧钥宽限截止（ms）；active 记录无此字段。 */
  retireAt?: number
}

/** `AuthSession.sessionKeys`：缺省 = none；revoked 只能重新登录（新 sid）。 */
export interface IWalnutAuthSessionKeys {
  state: IWalnutAdminConstSessionKeyState
  activeKid?: string
  registeredAt?: number
  revokedAt?: number
  keys: IWalnutAuthSessionKeyRecord[]
}

/**
 * Auth Session 服务职责：1. 管理用户登录会话的生命周期
 * 2. 存储和验证 Session Key（OPAQUE 协议产生的共享密钥）
 * 3. 派生用于 API 签名的子密钥（HKDF）
 * 4. 提供会话吊销能力（主动踢下线 / 风控）安全设计：
 * - Session Key 仅在创建时返回一次，后续只存储其 hash
 * - 使用 HKDF 派生子密钥，不同用途使用不同的 info 参数
 * - 使用 timingSafeEqual 防止时序攻击
 * - 支持按设备、按用户批量吊销会话
 */
@Injectable()
export class AuthSessionService {
  private readonly logger = new Logger(AuthSessionService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly tokenService: AppTokenService,
    // 会话撤销事件 → socket 层主动断开已建立连接。
    // 可选注入：EventEmitterModule 在 api / worker 都由 AppTechCoreModule 带上；
    // 纯单测可只构造前两个参数（不装 emitter 时事件面静默跳过）。
    @Optional() private readonly eventEmitter?: EventEmitter2,
    // R3-B1：跨实例事件总线。注入后由它统一「本地 emit + Redis publish」；
    // 未注入（旧单测 / 无观测组合）时回落 eventEmitter，语义不变。
    @Optional() private readonly eventBus?: AuthEventBusService,
  ) {}

  /**
   * 生成 Session Cache Key
   * 格式: auth:sessions:{userId}:{deviceId}:{sessionId}
   * 设计说明：- 支持按 userId / deviceId 批量删除（使用 pattern 匹配）
   * - sessionId 作为最细粒度的标识
   */
  private getCacheKey(userId: string, deviceId: string, sessionId: string): string {
    // RT 行的 session_id 是 PG uuid（带连字符），AT/RT JWT 的 sid 是 32 hex。
    // 会话键统一用**无连字符小写**形态，否则「按 RT 行 sessionId 删会话」会静默 miss。
    const normalizedSid = sessionId.replaceAll('-', '').toLowerCase()
    return `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:${deviceId}:${normalizedSid}`
  }

  /**
   * 延长会话 TTL（保持活跃）：每次签名校验后调用一次。
   * TTL 不越过绝对上限 —— 有 absoluteExpiresAt 时取剩余绝对时间与滑动 TTL 的较小值。
   */
  async touchAuthSessionTTL(userId: string, deviceId: string, sessionId: string): Promise<void> {
    const ttl = this.tokenService.getRefreshTokenExpireSeconds()
    const cacheKey = this.getCacheKey(userId, deviceId, sessionId)

    // 会话 TTL 不能越过绝对上限 —— 有 absoluteExpiresAt 时取「剩余绝对时间」
    // 与滑动 TTL 的较小值；已越过则直接删除（下一次 JWT 校验即 40101）。
    const session = await this.cacheService.get<AuthSession>(cacheKey)
    if (session?.absoluteExpiresAt !== undefined) {
      const remaining = session.absoluteExpiresAt - Date.now()
      if (remaining <= 0) {
        await this.cacheService.del(cacheKey)
        this.logger.warn(
          `Auth session absolute expired, removed: user=${userId}, device=${deviceId}, session=${sessionId}`,
        )
        // 绝对过期是独立终态，不能只删键静默返回 —— 调用方（refresh）
        // 需要 40123 让客户端登出，而不是继续拿新 AT。
        throw new WalnutAdminExceptionSessionAbsoluteExpired()
      }
      await this.cacheService.expire(cacheKey, Math.min(ttl, Math.floor(remaining / 1000)))
    } else {
      await this.cacheService.expire(cacheKey, ttl)
    }

    this.logger.debug(
      `Auth session TTL touched: user=${userId}, device=${deviceId}, session=${sessionId}`,
    )
  }

  /**
   * 创建登录会话使用场景：- 用户登录成功后调用（OPAQUE login finish）- 获得 OPAQUE 协议产生的 session key
   * @param userId User ID @param deviceId Device ID @param sessionKeyMaterial Session Key 材料
   * - OPAQUE: login finish 的 session key（string / Buffer）
   * - 其他认证方式: randomBytes(32) @returns sessionId 和原始 authSessionKey（注意仅返回一次）
   */
  async createAuthSession(
    userId: string,
    deviceId: string,
    sessionKeyMaterial: Buffer | string = randomBytes(32).toString('base64'),
    meta?: {
      realm?: IWalnutAdminRealm
      clientType?: IWalnutAdminClientType
      absoluteExpiresAt?: number
    },
  ): Promise<{
    sessionId: string
    authSessionKey: Buffer // 仅返回一次，客户端需要妥善保管
  }> {
    // 1. 生成随机 Session ID
    const sessionId = randomSessionId()

    // 2. 规范化 Session Key 为 Buffer
    const authSessionKey = normalizeToBuffer(sessionKeyMaterial)

    // 3. 计算 Session Key 的哈希值（存储到 Redis）
    const authSessionKeyHash = hash(authSessionKey)

    // 4. 构建会话数据（realm / clientType / 绝对上限随会话落库）
    const session: AuthSession = {
      authSessionKeyHash,
      ...(meta?.realm !== undefined ? { realm: meta.realm } : {}),
      ...(meta?.clientType !== undefined ? { clientType: meta.clientType } : {}),
      ...(meta?.absoluteExpiresAt !== undefined
        ? { absoluteExpiresAt: meta.absoluteExpiresAt }
        : {}),
      createdAt: Date.now(),
      lastAccessAt: Date.now(),
    }

    // 5. 存储到 Cache
    const ttl = this.tokenService.getRefreshTokenExpireSeconds()

    await this.cacheService.set(this.getCacheKey(userId, deviceId, sessionId), session, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl,
    })

    this.logger.log(
      `Auth session created: user=${userId}, device=${deviceId}, session=${sessionId}, ttl=${ttl}s`,
    )

    // 6. 返回 sessionId 和原始 authSessionKey（注意仅此一次）
    return {
      sessionId,
      authSessionKey, // 客户端需要存储此 key 用于后续签名
    }
  }

  /**
   * 获取 Auth Session Key Hash
   * 内部使用：用于密钥派生和验证
   * @returns Session Key 的 SHA-256 哈希值（Buffer）
   */
  async getAuthSessionKeyHash(
    userId: string,
    deviceId: string,
    sessionId: string,
  ): Promise<Buffer | null> {
    const raw: unknown = (await this.getAuthSessionRecord(userId, deviceId, sessionId))
      ?.authSessionKeyHash
    return normalizeAuthSessionKeyHash(raw)
  }

  /**
   * 写回整条会话记录（Sign v3 公钥登记的读改写；必须在 per-sid 锁内调用）。
   * TTL 沿用当前剩余生命周期（滑动上限 / 绝对上限取小），**不重置 TTL** 让 key 比会话活得久。
   * 已过绝对期限 → 与 `touchAuthSessionTTL` 同口径抛 40123（不写回）。
   */
  async saveAuthSessionRecord(
    userId: string,
    deviceId: string,
    sessionId: string,
    session: AuthSession,
  ): Promise<void> {
    const ttl = this.tokenService.getRefreshTokenExpireSeconds()
    const cacheKey = this.getCacheKey(userId, deviceId, sessionId)

    let effectiveTtl = ttl

    if (session.absoluteExpiresAt !== undefined) {
      const remaining = session.absoluteExpiresAt - Date.now()
      if (remaining <= 0) {
        await this.cacheService.del(cacheKey)
        throw new WalnutAdminExceptionSessionAbsoluteExpired()
      }
      effectiveTtl = Math.min(ttl, Math.floor(remaining / 1000))
    }

    if (effectiveTtl <= 0) {
      throw new WalnutAdminExceptionSessionAbsoluteExpired()
    }

    await this.cacheService.set(cacheKey, session, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: effectiveTtl,
    })

    this.logger.debug(
      `Auth session record saved: user=${userId}, device=${deviceId}, session=${sessionId}, ttl=${effectiveTtl}s`,
    )
  }

  /**
   * 读取会话记录的底层读腿：三态（记录 / null=键不存在 / `'error'`=Redis 读失败）。
   * 绝不把读失败伪装成「键不存在」—— 刷新预检会按 missing 撤销现役 RT，误判等于把
   * 一次 Redis 抖动变成全量会话吊销。
   */
  private async readAuthSessionRecord(
    userId: string,
    deviceId: string,
    sessionId: string,
    options: { logMissing: boolean },
  ): Promise<AuthSession | null | 'error'> {
    try {
      const session = await this.cacheService.get<AuthSession>(
        this.getCacheKey(userId, deviceId, sessionId),
      )

      if (isNil(session)) {
        if (options.logMissing) {
          this.logger.warn(
            `Auth session not found: user=${userId}, device=${deviceId}, session=${sessionId}`,
          )
        }
        return null
      }

      return session
    } catch (error: any) {
      this.logger.error(`Failed to get auth session record: ${error}`)
      return 'error'
    }
  }

  /**
   * 读取完整会话记录（JWT strategy 一次读同时拿 hash / realm / clientType，
   * 避免为了比对整个会话再多做一次 Redis GET）。
   * 读失败返回 null（调用方按 fail-closed 40101 处理）；需要区分「键缺失」与「读失败」
   * 的调用方（刷新预检不得因 Redis 故障撤销 RT）用 `getAuthSessionRecordOrError`。
   */
  async getAuthSessionRecord(
    userId: string,
    deviceId: string,
    sessionId: string,
  ): Promise<AuthSession | null> {
    const result = await this.readAuthSessionRecord(userId, deviceId, sessionId, {
      logMissing: true,
    })
    return result === 'error' ? null : result
  }

  /**
   * 三态读取会话记录：`AuthSession` = 存在、`null` = 键确实缺失、`'error'` = Redis 读失败。
   * 刷新链路的「missing 才撤销 RT」必须走本方法，不能把读失败当 missing。
   */
  async getAuthSessionRecordOrError(
    userId: string,
    deviceId: string,
    sessionId: string,
  ): Promise<AuthSession | null | 'error'> {
    return this.readAuthSessionRecord(userId, deviceId, sessionId, { logMissing: true })
  }

  /**
   * 只探测会话是否存在（R3-B1 socket reconcile 用）：`present` / `missing` / `error`。
   * 与 `getAuthSessionRecord` 的差别是**不把读失败伪装成 missing** —— reconcile 在
   * Redis 故障时不能误杀全部连接（HTTP 已 fail-closed），必须区分「键不在」与「读不到」。
   * 也不打 missing 的 warn（60s 扫描会把日志刷满）。
   */
  async getAuthSessionState(
    userId: string,
    deviceId: string,
    sessionId: string,
  ): Promise<'present' | 'missing' | 'error'> {
    const session = await this.readAuthSessionRecord(userId, deviceId, sessionId, {
      logMissing: false,
    })

    if (session === 'error') {
      return 'error'
    }

    return session === null ? 'missing' : 'present'
  }

  /**
   * 派生 API 签名密钥（HKDF-SHA256）：ikm = authSessionKeyHash，salt = aesKey，
   * info = 'walnut-admin-api-sign-v1'，输出 32 字节。
   * 用 HKDF 从高熵会话根密钥派生独立子密钥：salt/info 不同则密钥不同，单密钥泄露不影响其他用途。
   * LINK: ../../../../../../docs/src/zh-CN/content/backend/permissions/request-security.md#signing
   */
  async deriveApiSignKey(userId: string, deviceId: string, sessionId: string, aesKey: string) {
    try {
      // 1. 获取 Session Key Hash
      const authSessionKeyHash = await this.getAuthSessionKeyHash(userId, deviceId, sessionId)
      if (!authSessionKeyHash) {
        this.logger.warn(
          `Cannot derive sign key: session not found (user=${userId}, device=${deviceId}, session=${sessionId})`,
        )
        return null
      }

      // 1.1 HKDF info 是签名 / 加密不变量（ADR 0045），代码常量唯一真源
      const hkdfInfo = WalnutAdminConstCryptoHKDFInfo.API_SIGN

      // 2. 使用 HKDF 派生签名密钥
      const derivedKey = hkdfSync(
        'sha256',
        Buffer.from(authSessionKeyHash), // IKM: session root 密钥的前 2 字节
        Buffer.from(aesKey, 'utf8'), // salt: 设备握手密钥
        Buffer.from(hkdfInfo, 'utf8'), // info: 用途标识
        32, // length: 输出 32 字节
      )

      this.logger.debug(
        `API sign key derived: user=${userId}, device=${deviceId}, session=${sessionId}`,
      )

      return derivedKey
    } catch (error: any) {
      this.logger.error(`Failed to derive API sign key: ${error}`)
      return null
    }
  }

  /**
   * 按 clientType 精确吊销会话键（legacy `session_id=NULL` 无 sid 时的降级通道）：
   * 会话值里有登录时的 clientType（旧会话缺省 admin-web），逐个删同设备该端的键，
   * 不再退化成整设备清、误踢同设备另一端。
   */
  async revokeSessionByClientType(
    userId: string,
    deviceId: string,
    clientType: IWalnutAdminClientType,
  ): Promise<number> {
    const pattern = this.getCacheKey(userId, deviceId, '*')
    const keys = await this.cacheService.keysByPattern(pattern)
    let revoked = 0

    for (const cacheKey of keys) {
      const session = await this.cacheService.get<AuthSession>(cacheKey)
      // 旧会话没有 clientType 字段：与 `access-payload.validator` 的兼容口径一致按 admin-web
      const sessionClientType = session?.clientType ?? 'admin-web'
      if (sessionClientType !== clientType) {
        continue
      }

      await this.cacheService.del(cacheKey)
      revoked += 1

      // 精确到 sid 的撤销事件（socket 只断开该连接，不误伤同设备另一端）
      const sessionId = cacheKey.split(':').pop()
      this.emitSessionRevoked({
        userId,
        deviceId,
        ...(sessionId !== undefined && sessionId !== '' ? { sessionId } : {}),
      })
    }

    this.logger.log(
      `Sessions revoked by clientType: user=${userId}, device=${deviceId}, clientType=${clientType}, count=${revoked}`,
    )

    return revoked
  }

  /**
   * 主动吊销会话（踢下线 / 风控）：按 userId + 可选 deviceId / sessionId 组合清理。
   * 不传 deviceId 吊销该用户所有设备；不传 sessionId 吊销该设备所有会话。
   */
  async revokeSession(userId: string, deviceId?: string, sessionId?: string): Promise<void> {
    try {
      let pattern: string

      if (!isNil(sessionId) && !isNil(deviceId)) {
        // 吊销特定会话
        pattern = this.getCacheKey(userId, deviceId, sessionId)
        this.logger.log(
          `Revoking specific session: user=${userId}, device=${deviceId}, session=${sessionId}`,
        )
      } else if (!isNil(deviceId)) {
        // 吊销该设备的所有会话
        pattern = this.getCacheKey(userId, deviceId, '*')
        this.logger.log(`Revoking all sessions for device: user=${userId}, device=${deviceId}`)
      } else {
        // 吊销该用户的所有会话（所有设备）
        pattern = `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:*`
        this.logger.log(`Revoking all sessions for user: user=${userId}`)
      }

      await this.cacheService.delByPattern(pattern)

      // Redis 会话键删除后发**范围事件** —— socket 层据此断开该用户 /
      // 该设备 / 该 sid 的已建立连接（HTTP 面下一次请求 40101 不够：已连接的长连接
      // 不会再发请求，旧连接会继续收实时事件）。事件是 best-effort：监听器异常由 event-emitter 隔离，不影响撤销本身。
      this.emitSessionRevoked({
        userId,
        ...(isNil(deviceId) ? {} : { deviceId }),
        ...(isNil(sessionId) ? {} : { sessionId }),
      })

      this.logger.log(`Session(s) revoked successfully: pattern=${pattern}`)
    } catch (error: any) {
      this.logger.error(`Failed to revoke session: ${error}`)
      throw error
    }
  }

  /**
   * 吊销该用户会话但**保留指定 sid**（BE-05：换绑手机号等「全端下线 + 同事务
   * 为当前设备签发新会话」流程）。新会话 sid 只在提交后 hook 执行前才加入保留集，
   * 因此旧会话被清、新会话键存活；若事务回滚则不注册 hook，旧键也不会被误删。
   */
  async revokeSessionExcluding(
    userId: string,
    preserveSessionIds: ReadonlySet<string>,
  ): Promise<void> {
    if (preserveSessionIds.size === 0) {
      await this.revokeSession(userId)
      return
    }

    const preserved = new Set(
      [...preserveSessionIds].map((sid) => sid.replaceAll('-', '').toLowerCase()),
    )
    const pattern = `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${userId}:*`
    const keys = await this.cacheService.keysByPattern(pattern)

    for (const cacheKey of keys) {
      const rawSid = cacheKey.split(':').pop()
      const sid = rawSid?.replaceAll('-', '').toLowerCase()
      if (sid !== undefined && preserved.has(sid)) {
        continue
      }
      await this.cacheService.del(cacheKey)
    }

    this.emitSessionRevoked({ userId })
    this.logger.log(
      `Session(s) revoked except preserved: user=${userId}, preserved=${preserved.size}`,
    )
  }

  /**
   * 会话撤销事件的唯一出口：优先走跨实例总线（本地 emit + Redis publish），
   * 未装配总线时回落进程内 emitter（旧单测 / 无观测组合）。
   */
  private emitSessionRevoked(payload: IWalnutAdminAuthSessionRevokedEvent): void {
    if (this.eventBus !== undefined) {
      this.eventBus.emit('auth.session.revoked', payload)
      return
    }

    this.eventEmitter?.emit(WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED, payload)
  }
}

/* ============================================================
 * 工具函数
 * ============================================================ */

/**
 * 生成随机 Session ID（32 位十六进制）
 */
function randomSessionId(): string {
  return randomBytes(16).toString('hex')
}

/**
 * 计算 SHA-256 哈希为什么使用 SHA-256？
 * 1. 单向函数，无法从 hash 恢复原始 key
 * 2. 固定长度输出（32 字节），便于存储和比较
 * 3. 广泛使用的标准哈希算法
 */
function hash(input: Buffer): Buffer {
  return createHash('sha256').update(input).digest()
}

/**
 * 把 string 或 Buffer 规范化为 Buffer
 */
function normalizeToBuffer(input: Buffer | string): Buffer {
  if (Buffer.isBuffer(input)) {
    return input
  }

  // 假设 string 是 base64 编码（OPAQUE 协议的标准输出）
  return Buffer.from(input, 'base64')
}

/**
 * 归一 `authSessionKeyHash`：缓存层把 Buffer 序列化成 `{ type: 'Buffer', data: [...] }`，
 * 读回复水后可能是 Buffer / Uint8Array / JSON 形状。Sign v2 / v3 共用同一归一口径，
 * 避免响应签名等 `instanceof Uint8Array` 误判为空（BUG-2 不再犯）。
 */
export function normalizeAuthSessionKeyHash(raw: unknown): Buffer | null {
  if (raw === null || raw === undefined) return null
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw)
  if (
    typeof raw === 'object' &&
    (raw as { type?: unknown }).type === 'Buffer' &&
    Array.isArray((raw as { data?: unknown }).data)
  ) {
    return Buffer.from((raw as { data: number[] }).data)
  }
  return null
}
