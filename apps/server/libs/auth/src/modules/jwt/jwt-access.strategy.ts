import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PassportStrategy } from '@nestjs/passport'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import { WalnutAdminConstAppAuthStrategy } from '@walnut-server/const/app/strategy'
import { getWalnutAdminDeviceId } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import { RoleType } from '@walnut/contract'
import { ExtractJwt, Strategy } from 'passport-jwt'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { AuthSessionService } from '../session/session.service'

/**
 * P0-4 修复（2026-10-28）：JWT 层不再只验「签名 + 未过期」，validate 补查登录会话键
 * （`AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，键构造复用 AuthSessionService）。
 * 会话键缺失（登出/吊销/伪造 AT）→ 40101，不再依赖下游 sign guard 兜底；与 P0-2
 * 修复后的 sign guard 双因子校验构成双保险。
 *
 * P0-2（2026-12-10）：validate 再补两条：
 * 1. **授权版本比对** —— AT 的 `av` 与 `AUTH:USER:VERSION:<userId>` 不等即 40101。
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
    const deviceId = getWalnutAdminDeviceId(req)

    const session =
      payload.sid == null || deviceId == null
        ? null
        : await this.authSessionService.getAuthSessionRecord(payload.userId, deviceId, payload.sid)

    if (!session) {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // P1-6：绝对上限的 JWT 层兜底（refresh 链之外，AT 也不得越过）
    if (session.absoluteExpiresAt !== undefined && session.absoluteExpiresAt <= Date.now()) {
      await this.authSessionService.revokeSession(payload.userId, deviceId, payload.sid)
      throw new WalnutAdminExceptionSessionAbsoluteExpired()
    }

    // P1-2：AT claims（realm/ct）必须与会话记录一致 —— 会话记录是服务端签发时的
    // 权威副本。强制开关关闭时只观察（旧会话没有这两个字段，按 admin/admin-web 兼容）。
    const sessionRealm = session.realm ?? 'admin'
    const sessionClientType = session.clientType ?? 'admin-web'
    const tokenRealm = payload.realm ?? 'admin'
    const tokenClientType = payload.ct ?? 'admin-web'

    if (tokenRealm !== sessionRealm || tokenClientType !== sessionClientType) {
      const detail =
        `session client mismatch: userId=${payload.userId}, ` +
        `tokenRealm=${tokenRealm}, sessionRealm=${sessionRealm}, ` +
        `tokenClient=${tokenClientType}, sessionClient=${sessionClientType}`

      // P1-3：realm 一致且该端策略显式允许共享时，clientType 不一致不算违规
      const realmOk = tokenRealm === sessionRealm
      const shareAllowed =
        realmOk &&
        (await this.clientPolicyService.isShareTokenAllowed(sessionRealm, sessionClientType))

      if (!shareAllowed && this.clientPolicyService.isClientEnforced()) {
        this.logger.warn(`Access denied by AUTH_CLIENT_ENFORCE: ${detail}`)
        throw new WalnutAdminExceptionClientMismatch()
      }

      if (!shareAllowed) {
        this.logger.warn(`[AuthClientObserve] ${detail}`)
      }
    }

    // P0-2：授权版本比对（角色变更 / 禁用 / 软删 / 改密 / 全端登出后旧 AT 立即失效）
    // 独立错误码 40120：客户端语义是「强制刷新」，与 40101「AT 过期」区分。
    const versionOk = await this.cacheAuthzService.isVersionCurrent(payload.userId, payload.av)
    if (!versionOk) {
      throw new WalnutAdminExceptionAuthzVersionStale()
    }

    // P0-5：用实时授权快照覆盖 AT 快照（快照缺失时回退 payload：滚动发布窗口兼容）
    // 架构复审 P0：快照自带 `av`，必须与 AT 的 `av` 一致才可用 —— 否则并发下旧快照
    // （旧 av + 旧角色）会覆盖新 AT，造成角色回退或越权。不一致就回退 payload。
    const live = await this.cacheAuthzService.getLiveSnapshot(payload.userId)
    if (live === null || live.av !== (payload.av ?? 0)) {
      if (live !== null) {
        this.logger.warn(
          `Ignore stale authz snapshot: userId=${payload.userId}, snapshotAv=${live.av}, tokenAv=${payload.av ?? 0}`,
        )
      }
      return payload
    }

    return {
      ...payload,
      roleIds: live.roleIds,
      roleNames: live.roleNames as RoleType[],
      roleMode: live.roleMode,
      currentRole: live.currentRole as string,
      currentRoleName: live.currentRoleName as RoleType,
      mfaSetup: live.mfaSetup,
    }
  }
}
