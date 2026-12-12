import type { IAccessPayloadFacts } from './access-payload.validator'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { PassportStrategy } from '@nestjs/passport'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminDeviceIdWithSource } from '@walnut-server/cookie'
import { AuthMetricsService } from '@walnut-server/observability'
import { JwtKeyRingService } from '@walnut-server/token'
import { ExtractJwt, Strategy } from 'passport-jwt'
import { AuthPolicyService } from '../admission/auth-policy.service'
import { AuthClientPolicyService } from '../client/client-policy.service'
import {
  setAuthContextRealmFacts,
  setAuthContextSession,
  setAuthContextStage,
  setAuthContextSubject,
} from '../context/auth-context.writer'
import { AuthSessionService } from '../session/session.service'
import { validateAccessPayload } from './access-payload.validator'

/**
 * JWT 层不再只验「签名 + 未过期」，validate 补查登录会话键
 * （`AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，键构造复用 AuthSessionService）。
 * 会话键缺失（登出/吊销/伪造 AT）→ 40101，不再依赖下游 sign guard 兜底；与修复后的 sign guard 双因子校验构成双保险。validate 再补两条：
 * 1. **授权版本比对** —— AT 的 `av` 与 `AUTH:USER:VERSION:<userId>` 不等即 40120。
 * 角色变更 / 用户禁用或软删 / 改密 / 全端登出都会 INCR，撤销不再滞后一个 AT TTL；
 * 2. **实时授权快照覆盖** —— 快照由登录/刷新时从 `sys_user_role` 实时读出的角色组装，
 * 这里覆盖回 `request.user`，permission / role / MFA 守卫因此不再读登录时的 AT 快照（root / visitor 判定是 live membership）。
 * 性能口径：会话键 GET + 版本 GET + 快照 GET，共 3 次 Redis 读；与 guard 链既有缓存查询同量级（版本/快照都是 O(1) 单键）。
 */
@Injectable()
export class JwtAccessTokenStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.JWT_ACCESS_TOKEN,
) {
  private readonly logger = new Logger(JwtAccessTokenStrategy.name)

  constructor(
    private readonly authSessionService: AuthSessionService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly authPolicyService: AuthPolicyService,
    keyRingService: JwtKeyRingService,
    // R3-B0：40120-40124 的 HTTP 侧计数（WS 走 SocketAuthMiddleware 的 scope='ws'）。
    // @Optional：纯单测只构造前五个参数。
    @Optional() private readonly authMetrics?: AuthMetricsService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // 2A：按 header `kid` 从 AT ring 选 key（与 RT ring 独立）。
      // 未知 kid → passport fail → JwtAccessGuard 收敛为 40101。
      secretOrKeyProvider: keyRingService.createSecretOrKeyProvider('access'),
      // 对称 secret 场景必须显式钉死验签算法 —— passport-jwt 把这里原样透传给 jsonwebtoken 的 verify；不传时算法由 token header 的 alg 决定（算法降级面）。
      // 与 libs/token 的 JwtConfigClass.createJwtOptions.verifyOptions 同口径
      // （HTTP 侧走本 strategy，socket 握手侧走 tokenService.verifyAccessToken）。
      algorithms: ['HS256'],
      passReqToCallback: true,
    })
  }

  async validate(
    req: IWalnutAdminExpressRequest,
    payload: IWalnutAdminAccessTokenPayload,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    // 与 WS 握手共用同一份校验内核（设备来源/会话/绝对上限/realm·ct/av/实时快照）。
    // 设备来源必须保留：浏览器端只认签名 cookie，header 仅对非浏览器端生效。
    return validateAccessPayload(payload, getWalnutAdminDeviceIdWithSource(req), {
      authSessionService: this.authSessionService,
      cacheAuthzService: this.cacheAuthzService,
      clientPolicyService: this.clientPolicyService,
      authPolicyService: this.authPolicyService,
      logger: this.logger,
      metrics: this.authMetrics,
      scope: 'http',
      // K1：校验成功后写请求级 AuthContext（subject/session/realmFacts），再把 stage
      // 推进到 post-auth。写失败只告警，不改变认证结果（零行为）。
      onFacts: (facts) => this.writeAuthContextFacts(req, facts),
    })
  }

  /**
   * K1：JWT 校验内核的唯一上下文写入点，只写原始事实（不写 isRoot /
   * isVisitorOnly / effective 角色集）。`req.auth` 缺失时 no-op；写入异常
   * 吞掉并 warn —— 上下文是观察面，不能把写入失败变成新的 401/500。
   */
  private writeAuthContextFacts(
    request: IWalnutAdminExpressRequest,
    facts: IAccessPayloadFacts,
  ): void {
    const context = request.auth

    if (context === undefined || context === null) {
      return
    }

    try {
      // 先写不参与 finalize 断言的字段，subject 与 stage 最后写：任何一次写入失败
      // 都留下「stage=pre-auth / subject=null」的旧形态，finalize 断言不会因半写入
      // 把原本成功的请求变成 40101（零行为）。
      setAuthContextSession(context, facts.session)
      setAuthContextRealmFacts(context, facts.realmFacts)
      setAuthContextSubject(context, {
        userId: facts.payload.userId,
        sessionId: facts.sessionId,
        deviceId: facts.deviceId,
        realm: facts.realmFacts.tokenRealm,
        clientType: facts.realmFacts.tokenClientType,
        authzVersion: facts.payload.av ?? 0,
        roleIds: facts.payload.roleIds,
        roleNames: facts.payload.roleNames,
        roleMode: facts.payload.roleMode,
        currentRoleName: facts.payload.currentRoleName,
        mfaSetup: facts.payload.mfaSetup,
        mfaVerified: facts.payload.mfaVerified,
      })
      setAuthContextStage(context, 'post-auth')
    } catch (error) {
      this.logger.warn(
        `Failed to write AuthContext facts (requestId=${context.requestId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }
}
