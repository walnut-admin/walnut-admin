import { promisify } from 'node:util'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  AuthClientPolicyService,
  AuthPolicyService,
  AuthSessionService,
  validateAccessPayload,
} from '@walnut-server/auth'
import { AppTechCacheAuthzService, AppTechCacheDeviceService } from '@walnut-server/cache'
import { getWalnutAdminDeviceIdWithSource } from '@walnut-server/cookie'
import { AuthMetricsService } from '@walnut-server/observability'
import { SysDeviceRepositoryService } from '@walnut-server/system'
import { AppTokenService } from '@walnut-server/token'
import { DefaultClientType, DefaultRealm, Realm } from '@walnut/contract'
import { RequestHeaders } from '@walnut/contract/http'
import cookieParser from 'cookie-parser'
import { ISocket } from './socket'

/** 实时通道只服务 admin realm（与 SocketGateway 类级 @RequireRealm(ADMIN) 同口径） */
const SOCKET_ALLOWED_METADATA = {
  realms: [Realm.ADMIN],
  clientTypes: [],
  authenticatedOnly: false,
  authFlow: null,
  isPublic: false,
} as const

/**
 * F-02：握手校验从「只 decode 不验签」升级为与 HTTP 侧
 * jwt-access.strategy 同款三重校验 —— 验签名 + 过期（tokenService.verifyAccessToken，
 * verifyAsync）+ Redis 会话键存在性（AuthSessionService，登出 / 吊销 / 伪造 AT 一律拒）。
 * 缺 device cookie 或 payload.sid 无法构造会话键时同样拒绝，不做降级。
 * 组装点在 app 侧（可自由 import libs）；libs/token 只提供验签，不反向依赖 auth。
 */
@Injectable()
export class SocketAuthMiddleware {
  private readonly logger = new Logger(SocketAuthMiddleware.name)

  constructor(
    private readonly configService: ConfigService,
    private readonly tokenService: AppTokenService,
    private readonly authSessionService: AuthSessionService,
    // 拍板-4：设备封禁/锁定后不允许建立实时连接
    private readonly cacheDeviceService: AppTechCacheDeviceService,
    private readonly deviceRepo: SysDeviceRepositoryService,
    // 撤销版本在 WS 握手侧同样生效（否则角色变更/禁用后旧 AT 仍能收实时事件）
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    // realm/ct/share_token 校验与 HTTP 同源
    private readonly clientPolicyService: AuthClientPolicyService,
    // K4：socket 不经过 HTTP middleware / RealmGuard，握手用同一个 admission policy
    // 判 admin realm（40121/40122 与 HTTP 同源）
    private readonly authPolicyService: AuthPolicyService,
    // R3-B0：WS 侧的 40120-40123 计数（scope='ws'）
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {}

  /**
   * 设备状态闸门（拍板-4）：缓存优先、miss 回源 DB —— 与 HTTP 侧 DeviceGuard 同口径。
   * 返回 null = 设备行不存在（与 guard 的 40605 对应）。
   */
  private async getDeviceState(deviceId: string) {
    const cached = await this.cacheDeviceService.getSysDeviceCache(deviceId)

    if (cached) {
      return { banned: cached.banned, locked: cached.locked }
    }

    const dbDevice = await this.deviceRepo.findDeviceByDeviceId(deviceId)

    if (!dbDevice) {
      return null
    }

    await this.cacheDeviceService.setSysDeviceCache(dbDevice)

    return { banned: dbDevice.banned, locked: dbDevice.locked }
  }

  private async parseCookie(req: IWalnutAdminExpressRequest) {
    const cookieSecret = this.configService.get<string>('app.cookie.secret')
    const parser = promisify(cookieParser(cookieSecret))
    await parser(req, {} as IWalnutAdminExpressResponse)
  }

  async middleware(socket: ISocket, next: (err?: Error) => void) {
    try {
      // 1. get cookies（兼容 Web 的签名 DEVICE_ID cookie）并读取设备 id + 来源。
      // 来源要传给校验内核：浏览器端只认签名 cookie，header 仅对非浏览器端生效。
      const req = socket.request as IWalnutAdminExpressRequest
      await this.parseCookie(req)
      const device = getWalnutAdminDeviceIdWithSource(req)
      const deviceId = device?.deviceId

      // 2. get access token from handshake headers
      const authHeader = socket.handshake.headers.authorization?.replace('Bearer ', '') as string
      if (!authHeader) return next(new Error('Missing Bearer token'))

      // 3. get fingerprint from handshake headers
      const fingerprint = req.headers[RequestHeaders.FINGERPRINT.toLocaleLowerCase()] as string
      if (!fingerprint) return next(new Error('Missing fingerprint'))

      // 4. verify (signature + expiry) — F-02 前这里是 decodeAccessToken（不验签）
      const payload = await this.tokenService.verifyAccessToken(authHeader)

      if (!payload) return next(new Error('Invalid access token'))

      // 5. 与 HTTP 侧共用的 AT 校验内核：会话存在 / 绝对上限 / realm·ct / av / 实时快照
      // （不再只查会话键 + 版本，WS 与 HTTP 的判据保持同源）
      let user: IWalnutAdminAccessTokenPayload
      let realmFacts: IWalnutAdminAuthRealmFacts | null = null
      try {
        user = await validateAccessPayload(payload, device, {
          authSessionService: this.authSessionService,
          cacheAuthzService: this.cacheAuthzService,
          clientPolicyService: this.clientPolicyService,
          authPolicyService: this.authPolicyService,
          logger: this.logger,
          metrics: this.authMetrics,
          scope: 'ws',
          onFacts: (facts) => {
            realmFacts = facts.realmFacts
          },
        })
      } catch {
        return next(new Error('Invalid access token'))
      }

      // 5.1 实时通道只服务 admin realm：类级 `@RequireRealm(ADMIN)` 只对 HTTP 生效，
      // socket 握手不经过 HTTP middleware / RealmGuard，必须在这里用同一个 admission
      // policy 判 40122（app realm token 直接断开）。
      const accessDecision = this.authPolicyService.evaluateAccess({
        subject: {
          realm: user.realm ?? DefaultRealm,
          clientType: user.ct ?? DefaultClientType,
        },
        realmFacts,
        metadata: SOCKET_ALLOWED_METADATA,
      })

      if (!accessDecision.allow) {
        // 40121（身份不一致）在 JWT 层始终 enforce；40122 是 admin realm 端点约束。
        return next(
          new Error(accessDecision.code === 40121 ? 'Client mismatch' : 'Realm not allowed'),
        )
      }

      if (deviceId === undefined || deviceId === '') {
        return next(new Error('Device not acceptable'))
      }

      // 5.5 device state — 拍板-4：封禁 / 锁定的设备不允许握手（原先只验 JWT + 会话键，
      // 已封设备照常建连收实时事件）。与 HTTP 侧同口径：行不存在按「设备不可用」拒绝。
      const deviceState = await this.getDeviceState(deviceId)

      if (!deviceState) {
        return next(new Error('Device not acceptable'))
      }

      if (deviceState.banned) {
        return next(new Error('Device banned'))
      }

      if (deviceState.locked) {
        return next(new Error('Device locked'))
      }

      // 6. hang to socket.data（sid 供「按会话撤销」精确断开用；旧 AT 可缺省）
      // R3-B1：av / realm / ct 一并落盘 —— socket reconcile 直接与 Redis 权威状态比较，
      // 不需要为每个连接重新解析 AT。
      socket.data = {
        userId: user.userId,
        deviceId,
        fingerprint,
        sid: user.sid ?? '',
        av: user.av ?? 0,
        realm: user.realm ?? DefaultRealm,
        ct: user.ct ?? DefaultClientType,
      }

      next()
    } catch (e) {
      next(e as Error)
    }
  }
}
