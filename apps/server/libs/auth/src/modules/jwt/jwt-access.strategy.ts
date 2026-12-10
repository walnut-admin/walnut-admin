import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import { ExtractJwt, Strategy } from 'passport-jwt'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { AuthSessionService } from '../session/session.service'
import { validateAccessPayload } from './access-payload.validator'

/**
 * P0-4 修复（2026-10-28）：JWT 层不再只验「签名 + 未过期」，validate 补查登录会话键
 * （`AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，键构造复用 AuthSessionService）。
 * 会话键缺失（登出/吊销/伪造 AT）→ 40101，不再依赖下游 sign guard 兜底；与 P0-2
 * 修复后的 sign guard 双因子校验构成双保险。
 *
 * P0-2（2026-12-10）：validate 再补两条：
 * 1. **授权版本比对** —— AT 的 `av` 与 `AUTH:USER:VERSION:<userId>` 不等即 40120。
 *    角色变更 / 用户禁用或软删 / 改密 / 全端登出都会 INCR，撤销不再滞后一个 AT TTL；
 * 2. **实时授权快照覆盖** —— 快照由登录/刷新时从 `sys_user_role` 实时读出的角色组装，
 *    这里覆盖回 `request.user`，permission / role / MFA 守卫因此不再读登录时的 AT 快照
 *    （root / visitor 判定是 live membership）。
 *
 * 性能口径：会话键 GET + 版本 GET + 快照 GET，共 3 次 Redis 读；与 guard 链既有缓存
 * 查询同量级（版本/快照都是 O(1) 单键）。
 */
@Injectable()
export class JwtAccessTokenStrategy extends PassportStrategy(
  Strategy,
  WalnutAdminConstAppAuthStrategy.JWT_ACCESS_TOKEN,
) {
  private readonly logger = new Logger(JwtAccessTokenStrategy.name)

  constructor(
    configService: ConfigService,
    private readonly authSessionService: AuthSessionService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly clientPolicyService: AuthClientPolicyService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get('jwt.access.secret') as string,
      // F-42：对称 secret 场景必须显式钉死验签算法 —— passport-jwt 把这里原样透传给
      // jsonwebtoken 的 verify；不传时算法由 token header 的 alg 决定（算法降级面）。
      // 与 libs/token 的 JwtConfigClass.createJwtOptions().verifyOptions 同口径
      // （HTTP 侧走本 strategy，socket 握手侧走 tokenService.verifyAccessToken）。
      algorithms: ['HS256'],
      passReqToCallback: true,
    })
  }

  async validate(
    req: IWalnutAdminExpressRequest,
    payload: IWalnutAdminAccessTokenPayload,
  ): Promise<IWalnutAdminAccessTokenPayload> {
    // P1-8：与 WS 握手共用同一份校验内核（会话/绝对上限/realm·ct/av/实时快照）
    return validateAccessPayload(payload, getWalnutAdminDeviceId(req), {
      authSessionService: this.authSessionService,
      cacheAuthzService: this.cacheAuthzService,
      clientPolicyService: this.clientPolicyService,
      logger: this.logger,
    })
  }
}
