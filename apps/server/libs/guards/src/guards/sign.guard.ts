import type { WalnutLockService } from '@walnut-server/lock'
import type { IWalnutAdminClientType } from '@walnut/contract'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { AuthSessionService } from '@walnut-server/auth'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { MiniAppSignService } from '@walnut-server/auth/modules/sign/miniapp-sign.service'
import { AppTechCacheRsaService, AppTechCacheSignService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import {
  AppTechCookieService,
  getWalnutAdminCookie,
  getWalnutAdminCookieString,
  getWalnutAdminDeviceId,
} from '@walnut-server/cookie'
import {
  WalnutAdminExceptionExpiredSignature,
  WalnutAdminExceptionInvalidSignature,
} from '@walnut-server/exceptions/business/auth'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { AppTokenService } from '@walnut-server/token'
import { ClientType, isBrowserClientType, Realm } from '@walnut/contract'
import { RequestHeaders } from '@walnut/contract/http'
import { parseNativeSignHeaderValue } from '@walnut/utils/sign-header'
import {
  buildSignRaw,
  MINIAPP_SIGN_UA,
  splitPathAndQuery,
  stripApiPrefix,
} from '@walnut/utils/sign-raw'
import isNil from 'lodash/isNil.js'
import { resolveGuardRequestClientType } from './client-profile'

export const WalnutAdminConstDecoratorSignFreeKey = Symbol('WALNUT_ADMIN_CONST_DECORATOR_SIGN_FREE')

export function WalnutAdminGuardSignFree() {
  return SetMetadata(WalnutAdminConstDecoratorSignFreeKey, true)
}

/**
 * 签名验证守卫（支持单因子/双因子 HMAC）。
 * 1. 未登录：单因子 HMAC-SHA256(raw, aesKey)，用于注册、握手等公开接口；
 * 2. 已登录：双因子 HMAC-SHA256(raw, sessionDerivedKey)，
 * sessionDerivedKey = HKDF(sessionKeyHash, aesKey, info)。
 * 安全特性：RSA 证书握手防中间人；timestamp 5 分钟窗口 + nonce 去重防重放；
 * Sign Ticket 做会话绑定；多因子 HMAC 覆盖 METHOD + PATH + BODY + timestamp +
 * nonce + ua。
 */
@Injectable()
export class WalnutAdminGuardSign implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardSign.name)

  // 时间戳容差（毫秒）
  private readonly TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000 // 5 分钟

  // Nonce 格式正则（32 位十六进制）
  private readonly NONCE_REGEX = /^[0-9a-f]{32}$/i

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cookieService: AppTechCookieService,
    private readonly cacheRsaService: AppTechCacheRsaService,
    private readonly authSessionService: AuthSessionService,
    private readonly configService: ConfigService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly tokenService: AppTokenService,
    /** 准入 PDP（K3）：Sign 的「要不要做」与 native 登录入口免签都由 policy 决策 */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
    /** native per-session signKey（缺失时 native 请求 fail-closed 40112） */
    @Optional()
    private readonly miniAppSignService?: MiniAppSignService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // return true
    const signFree = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorSignFreeKey,
      [context.getHandler(), context.getClass()],
    )

    const req = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    const nativePreAuth = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorAuthMetadataKey.NATIVE_PREAUTH,
      [context.getHandler(), context.getClass()],
    )

    // Sign 义务由 AuthPolicyService 决策（原 @SignFree / Postman 跳过 +
    // `@NativePreAuth` 登录入口免签；读失败不跳过）。guard 不再自己解析端策略。
    const clientType = resolveGuardRequestClientType(req)
    const hasUser = req.user !== undefined && req.user !== null

    const decision =
      this.authPolicyService === undefined
        ? {
            requireSign: signFree !== true && req.isPostman !== true,
            mode: isBrowserClientType(clientType) ? ('anonymous' as const) : ('session' as const),
            source: 'policy-failure' as const,
            reason: 'policy_read_failed' as const,
          }
        : await this.authPolicyService.evaluateSign({
            stage: hasUser ? 'post-auth' : 'pre-auth',
            subject: hasUser
              ? {
                  realm: req.user?.realm === Realm.APP ? Realm.APP : Realm.ADMIN,
                  clientType,
                }
              : null,
            declaration: req.auth?.declaration ?? null,
            endpoint: { signFree: signFree === true, nativePreAuth: nativePreAuth === true },
            isPostman: req.isPostman === true,
          })

    if (!decision.requireSign) {
      this.logger.debug(`Sign guard: skipped (${decision.source}: ${decision.reason})`)
      return true
    }

    // 2.6：native 通道（per-session signKey + HMAC-SHA256）由 decision.mode 决定。
    // **不回落浏览器分支**（cookie + RSA/AES）：原生端没有 cookie jar，回落必然假红，
    // 更危险的是把「没有 signKey」误判成「可以走别的通道」。策略缺失时同样 fail-closed。
    if (decision.mode === 'session') {
      return this.canActivateNative(req, clientType)
    }

    // 3. 提取并验证必需的 Request 头（Cookie）
    const { sign, ua, nonce, timestamp, deviceId, signTicket } = this.extractRequestMetadata(req)

    // 4. 验证 RSA 证书（确保已完成握手）
    await this.cacheRsaService.getRsaPubKeyCache(deviceId)

    // 5. 验证时间戳（防止重放攻击）
    this.validateTimestamp(timestamp)

    // 6. 验证并记录 Nonce（防止重复 Request）
    await this.validateAndRecordNonce(nonce)

    // 7. 验证 Sign Ticket（会话绑定）
    await this.validateSignTicket(deviceId, signTicket, req)

    // 8. 获取 AES Key（客户端握手时协商的密钥）
    const aesKey = await this.getAesKey(deviceId)

    // 9. 从Request中获取用户会话
    const userSession = req.user

    // 10. 生成签名原文（与客户端同一纯函数：`@walnut/utils/sign-raw`）
    const APIPrefix = this.configService.get<string>('app.api.prefix')!
    const APIVersion = this.configService.get<string>('app.api.version')!
    const { path, query } = splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion))
    const raw = buildSignRaw({
      method: req.method,
      path,
      query,
      body: req.body,
      timestamp: Number(timestamp),
      nonce,
      ua,
    })

    // 原文（含 body 中的 ticket / 口令 / PII）不入日志：只打长度 + 摘要，
    // 与下面 signature mismatch 的摘要口径一致，排障可对账且不可重放。
    this.logger.debug(`Sign guard: raw length=${raw.length}, raw digest=${this.secretDigest(raw)}`)

    // 11. 根据是否登录选择签名模式
    let serverSign: string
    let signMode: 'single-factor' | 'dual-factor'

    if (userSession) {
      // 【已登录】双因子模式：使用 Session Key 派生密钥
      serverSign = await this.computeDualFactorSignature(
        raw,
        userSession.userId,
        deviceId,
        userSession.sid!,
        aesKey,
      )
      signMode = 'dual-factor'
      this.logger.debug(
        `Sign guard: using dual-factor mode (user=${userSession.userId}, session=${userSession.sid})`,
      )
    } else {
      // 【未登录】单因子模式：仅使用 AES Key
      serverSign = this.computeSingleFactorSignature(raw, aesKey)
      signMode = 'single-factor'
      this.logger.debug(`Sign guard: using single-factor mode (device=${deviceId})`)
    }

    // 12. 安全比对签名（防止时序攻击）
    if (!this.timingSafeCompare(sign, serverSign)) {
      // 原文（server 签名 + 完整 raw body）不入日志 —— raw 里是请求体（登录密码、
      // 验证码、PII），签名本身泄漏则 attacker 可直接重放。改打摘要：同一 raw 在两侧算出的
      // 摘要一致即可判定「原文一致但密钥不同」，排障信息不丢。
      this.logger.error(
        `Sign guard: signature mismatch (${signMode})\n` +
          `  Client digest: ${this.secretDigest(sign)}\n` +
          `  Server digest: ${this.secretDigest(serverSign)}\n` +
          `  Raw length: ${raw.length}, raw digest: ${this.secretDigest(raw)}`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    this.logger.debug(`Sign guard: signature verified (${signMode})`)

    return true
  }

  /**
   * 3'. 非浏览器端签名校验（miniapp / mobile-app，admin 与 app 会话共用）；通道由 AT `ct` 决定。
   * `X-Sign` 双解析：新 `v1.<kid>.<hmac>`（kid 在信封内、默认最小三头、无 Mode）与旧裸 hex +
   * `X-Sign-Key-Id`（`X-Sign-Mode: native|miniapp` 可选，缺失视同 native）。
   * 其它非空 mode / 畸形或冲突信封 40112、时间戳越窗 40113；**不回落浏览器分支**。
   */
  private async canActivateNative(
    req: IWalnutAdminExpressRequest,
    clientType: IWalnutAdminClientType,
  ): Promise<boolean> {
    const signMode = this.readHeader(req, 'x-sign-mode')
    const legacyKeyId = this.readHeader(req, 'x-sign-key-id')
    const signValue = this.readHeader(req, 'x-sign')
    const nonce = this.readHeader(req, 'x-nonce')
    const timestamp = this.readHeader(req, 'x-timestamp')
    const deviceId = getWalnutAdminDeviceId(req)
    const user = req.user

    // 新/旧格式只按 `X-Sign` 值区分（`v1.` 前缀 vs 裸 hex），不依赖 UA / 路径 / 声明头。
    const parsedSign = signValue === undefined ? undefined : parseNativeSignHeaderValue(signValue)
    let signKeyId: string | undefined
    let signature: string | undefined

    if (parsedSign?.format === 'v1') {
      signKeyId = parsedSign.kid
      signature = parsedSign.hmac
      // 双发窗口内若旧头仍在：必须与信封 kid 一致，否则 fail-closed（不静默择一）。
      if (legacyKeyId !== undefined && legacyKeyId !== parsedSign.kid) {
        this.logger.error(
          `Sign guard (native): X-Sign-Key-Id conflicts with v1 X-Sign kid (client=${clientType})`,
        )
        throw new WalnutAdminExceptionInvalidSignature()
      }
    } else if (parsedSign?.format === 'legacy') {
      // 旧客户端：裸 hex 签名 + X-Sign-Key-Id（缺 kid 由下面元数据检查拒绝）。
      signKeyId = legacyKeyId
      signature = parsedSign.hmac
    } else if (parsedSign?.format === 'invalid') {
      this.logger.error(
        `Sign guard (native): malformed X-Sign (client=${clientType}, reason=${parsedSign.reason})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 新客户端停发 X-Sign-Mode（缺失 = native）；旧值 native / miniapp 继续接受，其它非空值拒绝。
    const signModeValid = signMode === undefined || signMode === 'native' || signMode === 'miniapp'

    if (
      !signModeValid ||
      signKeyId === undefined ||
      signature === undefined ||
      nonce === undefined ||
      timestamp === undefined ||
      deviceId === undefined ||
      user === null ||
      user === undefined ||
      typeof user.userId !== 'string' ||
      typeof user.sid !== 'string' ||
      user.sid === ''
    ) {
      this.logger.error(
        `Sign guard (native): missing or invalid metadata (client=${clientType}, ` +
          `signMode=${String(signMode)}, signFormat=${parsedSign?.format ?? 'missing'}, ` +
          `hasKeyId=${signKeyId !== undefined}, hasNonce=${nonce !== undefined}, ` +
          `hasTimestamp=${timestamp !== undefined}, hasDevice=${deviceId !== undefined}, ` +
          `hasUser=${user !== null && user !== undefined})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 通道由 **AT ct**（服务端签发值）决定；声明头不能把别的端指到 native 通道。
    const channel = this.resolveNativeSignChannel(clientType)

    if (channel === null) {
      this.logger.error(
        `Sign guard (native): no signKey channel for client=${clientType}, rejecting`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 时间戳：格式错 = 40112；越窗 = 40113（与浏览器分支的窄口径区分）
    const ts = Number(timestamp)
    if (!Number.isFinite(ts)) {
      this.logger.error('Sign guard (native): invalid timestamp format')
      throw new WalnutAdminExceptionInvalidSignature()
    }
    const diff = Math.abs(Date.now() - ts)
    if (diff > this.TIMESTAMP_TOLERANCE_MS) {
      this.logger.error(`Sign guard (native): timestamp expired, diff=${diff}ms`)
      throw new WalnutAdminExceptionExpiredSignature()
    }

    if (!this.NONCE_REGEX.test(nonce)) {
      this.logger.error('Sign guard (native): invalid nonce format')
      throw new WalnutAdminExceptionInvalidSignature()
    }

    if (channel.service === undefined) {
      this.logger.error(`Sign guard (native): ${channel.name} sign service unavailable, rejecting`)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 签名原文：与服务端浏览器分支同一纯函数，唯一差异是通道固定 UA 段
    const APIPrefix = this.configService.get<string>('app.api.prefix')!
    const APIVersion = this.configService.get<string>('app.api.version')!
    const { path, query } = splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion))
    const raw = buildSignRaw({
      method: req.method,
      path,
      query,
      body: req.body,
      timestamp: ts,
      nonce,
      ua: channel.ua,
    })

    // signKey 归属 + HMAC 一起在服务内校验（Redis 不存明文 key；signKey 由会话 hash 派生）
    const keyValid = await channel.service.verify({
      signKeyId,
      signature,
      raw,
      userId: user.userId,
      deviceId,
      sessionId: user.sid,
    })

    if (!keyValid) {
      this.logger.error(
        `Sign guard (native): signature invalid or signKey not bound to this session ` +
          `(client=${clientType}, user=${user.userId}, device=${deviceId})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // nonce 一次性：签名有效后才写入，避免无效请求消耗 nonce 空间
    const recorded = await this.cacheSignService.setNonceCache(nonce)
    if (!recorded) {
      this.logger.error('Sign guard (native): duplicate nonce detected')
      throw new WalnutAdminExceptionInvalidSignature()
    }

    this.logger.debug(`Sign guard (native): verified (client=${clientType}, user=${user.userId})`)
    return true
  }

  /**
   * 选 native 签名通道：只认 AT `ct`。miniapp 与 mobile-app 共用同一 UA / signKey 通道
   * （admin 与 app 会话都走这里，signKey 已绑定 user/device/sid）；
   * 其余端 `service: undefined` 由调用方 fail-closed。
   */
  private resolveNativeSignChannel(clientType: IWalnutAdminClientType): {
    name: string
    ua: string
    service: MiniAppSignService | undefined
  } {
    if (clientType === ClientType.MINIAPP || clientType === ClientType.MOBILE_APP) {
      return { name: clientType, ua: MINIAPP_SIGN_UA, service: this.miniAppSignService }
    }

    return { name: clientType, ua: MINIAPP_SIGN_UA, service: undefined }
  }

  /** 只读取字符串 header（数组取首项；空串视同缺失） */
  private readHeader(req: IWalnutAdminExpressRequest, name: string): string | undefined {
    const value = req.headers?.[name]
    if (typeof value === 'string' && value !== '') {
      return value
    }
    if (Array.isArray(value)) {
      const first = value[0]
      return typeof first === 'string' && first !== '' ? first : undefined
    }
    return undefined
  }

  /**
   * 提取 Request 元数据
   */
  private extractRequestMetadata(req: IWalnutAdminExpressRequest) {
    const sign = req.headers[RequestHeaders.SIGN.toLowerCase()] as string
    const ua = req.headers[RequestHeaders.USER_AGENT.toLowerCase()] as string
    const nonce = req.headers[RequestHeaders.NONCE.toLowerCase()] as string
    const timestamp = req.headers[RequestHeaders.TIMESTAMP.toLowerCase()] as string
    const deviceId = getWalnutAdminCookie(req, WalnutAdminConstCookieKeys.DEVICE_ID)
    // SIGN_TICKET 用 String 版本（同 DEVICE_ID）：cookie-parser 对签名错误的旧 cookie
    // 返回 false 而非 undefined，裸取值会进「与缓存不符」分支且日志摘要先崩（update(false)）。
    // 归一成缺失后走重签；签名合法但与缓存不符仍是 40112。
    const signTicket = getWalnutAdminCookieString(req, WalnutAdminConstCookieKeys.SIGN_TICKET)

    if (!sign || !ua || !nonce || !timestamp || !deviceId) {
      this.logger.error(
        `Sign guard: missing required metadata\n` +
          `  sign: ${!!sign}\n` +
          `  ua: ${!!ua}\n` +
          `  nonce: ${!!nonce}\n` +
          `  timestamp: ${!!timestamp}\n` +
          `  deviceId: ${!!deviceId}`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    return { sign, ua, nonce, timestamp, deviceId, signTicket }
  }

  /**
   * 验证时间戳
   */
  private validateTimestamp(timestamp: string) {
    const ts = Number(timestamp)
    if (!Number.isFinite(ts)) {
      this.logger.error(`Sign guard: invalid timestamp format: ${timestamp}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    const now = Date.now()
    const diff = Math.abs(now - ts)

    if (diff > this.TIMESTAMP_TOLERANCE_MS) {
      this.logger.error(
        `Sign guard: timestamp expired\n` +
          `  Server: ${now}\n` +
          `  Client: ${ts}\n` +
          `  Diff: ${diff}ms (max: ${this.TIMESTAMP_TOLERANCE_MS}ms)`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }
  }

  /**
   * 验证并记录 Nonce（：SET NX EX 原子判重）
   */
  private async validateAndRecordNonce(nonce: string) {
    // 验证格式
    if (!this.NONCE_REGEX.test(nonce)) {
      this.logger.error(`Sign guard: invalid nonce format: ${nonce}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 原子写入：写入失败 = 该 nonce 已被消费（含并发同 nonce 的后到者）
    const recorded = await this.cacheSignService.setNonceCache(nonce)

    if (!recorded) {
      this.logger.error(`Sign guard: duplicate nonce detected: ${nonce}`)
      throw new WalnutAdminExceptionInvalidSignature()
    }
  }

  /**
   * 验证 Sign Ticket
   */
  private async validateSignTicket(
    deviceId: string,
    signTicket: string | undefined,
    req: IWalnutAdminExpressRequest,
  ) {
    const cachedSignTicket = await this.cacheSignService.getSignTicketCache(deviceId)

    // 缓存存在 - 快速路径(无锁)
    if (!isNil(cachedSignTicket)) {
      if (!isNil(signTicket) && signTicket !== cachedSignTicket) {
        // signTicket 是会话绑定的凭据（Cookie 值，可被直接回放），error 级日志会落盘
        // —— 同样只打摘要。
        this.logger.error(
          `Sign guard: sign ticket mismatch\n` +
            `  Cookie digest: ${this.secretDigest(signTicket)}\n` +
            `  Cache digest: ${this.secretDigest(cachedSignTicket)}`,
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
  private async generateSignTicketWithLock(deviceId: string, req: IWalnutAdminExpressRequest) {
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
  private setSignTicketCookie(req: IWalnutAdminExpressRequest, ticket: string) {
    this.cookieService.setResponseCookie(req, [
      {
        key: WalnutAdminConstCookieKeys.SIGN_TICKET,
        value: ticket,
        options: { maxAge: this.tokenService.getAccessTokenExpireSeconds() * 1000 },
      },
    ])
  }

  /**
   * 获取 AES Key
   */
  private async getAesKey(deviceId: string): Promise<string> {
    const aesKey = await this.cacheSignService.getAesKeyCache(deviceId)

    if (isNil(aesKey)) {
      this.logger.error(`Sign guard: AES key not found for device=${deviceId}`)
      throw new WalnutAdminExceptionExpiredSignature()
    }

    // aesKey 是握手协商的会话密钥（HMAC 的 key），任何长度前缀都不该入日志；
    // 打长度即可区分「拿到了空值 / 拿到了完整密钥」。
    this.logger.debug(`Sign guard: aesKey length => ${aesKey.length}`)
    return aesKey
  }

  /**
   * 计算单因子签名（未登录模式）公式：HMAC-SHA256(raw, aesKey)
   * @param raw 签名原文
   * @param aesKey 设备握手时协商的 AES 密钥
   * @returns 签名（hex 编码）
   */
  private computeSingleFactorSignature(raw: string, aesKey: string): string {
    return createHmac('sha256', aesKey).update(raw, 'utf8').digest('hex')
  }

  /**
   * 计算双因子签名（已登录）：HMAC-SHA256(raw, HKDF(sessionKeyHash, aesKey, info))。
   * 结合用户会话与设备密钥：AES key 泄露也无法伪造其他用户签名，且支持按用户吊销。
   */
  private async computeDualFactorSignature(
    raw: string,
    userId: string,
    deviceId: string,
    sessionId: string,
    aesKey: string,
  ): Promise<string> {
    // 1. 派生基于 Session Key 的签名密钥
    const derivedSignKey = await this.authSessionService.deriveApiSignKey(
      userId,
      deviceId,
      sessionId,
      aesKey,
    )

    if (!derivedSignKey) {
      // req.user 存在时双因子派生失败**直接拒绝**，不再降级单因子。
      // 降级曾让「正确签名的伪造 AT + 设备 aesKey + 显式单因子签名」绕过会话绑定
      // （会话吊销对自选签名模式的客户端不设防）；未登录请求仍走单因子（登录/握手端点）。
      this.logger.error(
        `Sign guard: session not found for authenticated request, rejecting ` +
          `(user=${userId}, device=${deviceId}, session=${sessionId})`,
      )
      throw new WalnutAdminExceptionInvalidSignature()
    }

    // 2. 使用派生密钥计算 HMAC
    return createHmac('sha256', Buffer.from(new Uint8Array(derivedSignKey)))
      .update(raw, 'utf8')
      .digest('hex')
  }

  /**
   * 日志用摘要（sha256 前 8 个十六进制字符）
   * 签名 / 签名原文（含请求体）不得入日志。摘要足以支撑排障判断
   * （「两侧算的是不是同一份原文」「客户端送来的签名有没有变」），但无法反推原文或密钥。
   */
  private secretDigest(value: string) {
    return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8)
  }

  /**
   * 安全比对签名（防止时序攻击）
   */
  private timingSafeCompare(clientSign: string, serverSign: string): boolean {
    if (clientSign.length !== serverSign.length) {
      return false
    }

    try {
      return timingSafeEqual(Buffer.from(clientSign, 'hex'), Buffer.from(serverSign, 'hex'))
    } catch {
      return false
    }
  }
}
