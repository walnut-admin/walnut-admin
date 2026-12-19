import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../client/client-context'
import { randomBytes } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheAuthzService } from '@walnut-server/cache'
import {
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientNotAllowed,
} from '@walnut-server/exceptions/business/auth'
import { SysUserDeviceSharedService, SysUserLockService } from '@walnut-server/identity'
import { AppTokenService } from '@walnut-server/token'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import { DefaultClientType, DefaultRealm } from '@walnut/contract'
import {
  resolveCapabilityObligation,
  resolveMfaSetupRequiredByPolicy,
} from '../admission/auth-policy.resolver'
import { AuthPolicyService } from '../admission/auth-policy.service'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { AuthRefreshSharedService } from '../refresh/shared/refresh.shared.service'
import { AuthSessionService } from '../session/session.service'
import { digestLogIdentifier } from './log-privacy'

/**
 * refresh 写腿（generateRefreshToken）迁 PG —— 事务句柄
 * `dbSession: ClientSession` → `em?: EntityManager`（controller 传 ctx.em）。
 */
@Injectable()
export class AuthSharedService {
  private readonly logger = new Logger(AuthSharedService.name)

  constructor(
    private readonly tokenService: AppTokenService,
    private readonly authRefreshSharedService: AuthRefreshSharedService,
    private readonly userDeviceSharedService: SysUserDeviceSharedService,
    private readonly authSessionService: AuthSessionService,
    private readonly userLockService: SysUserLockService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    // 端级策略 + 登录入口 realm 绑定
    private readonly clientPolicyService: AuthClientPolicyService,
    // 认证领域事件（结构化日志 + 指标，不新增基础设施）
    private readonly authAuditService: AuthAuditService,
    // 登录身份一致性（realm 比较统一在 admission policy；K6 起无条件 enforce）
    private readonly authPolicyService: AuthPolicyService,
  ) {}

  /**
   * @description generate auth tokens, return accessToken and refreshToken
   * `clientContext` 由登录入口解析（header / body / 默认 admin-web）。本方法负责：
   * 1. realm 绑定校验（K6 起无条件 enforce）；2. 读端级策略、应用「拒绝 / 替换 / 共享」与 max_sessions；
   * 3. 会话记录写入 realm/clientType/绝对上限，AT/RT claims 同步；RT 行写 client_type。不传 `clientContext` 的旧调用方保持 admin / admin-web 行为（零回归）。
   */
  async generateAuthTokens(
    payload: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    em?: EntityManager,
    sessionKey?: string,
    clientContext?: IWalnutAdminClientContext,
  ) {
    const context: IWalnutAdminClientContext = clientContext ?? {
      clientType: DefaultClientType,
      isBrowser: true,
      declared: false,
    }

    // K7a：会话 realm 只取 payload（账号 `user.realm` 的签发快照），不再从
    // clientType 推导，也没有 context.realm 默认值。载体是否允许该域仍是纵深断言
    // （40121）：登录入口的主判定在 `assertLoginEntryRealm`（40137）。
    const sessionRealm = payload.realm ?? DefaultRealm
    this.authPolicyService.assertCarrierRealm({
      userRealm: sessionRealm,
      userId: payload.userId,
      clientType: context.clientType,
    })

    // 按用户实际 realm × 入口 clientType 读策略（跨域已由载体断言拒绝）；
    // F-04 残余：改用 resolveWithMeta —— readFailed ⇒ 40122，先于任何写腿（旧 resolve 回落默认放行）。
    const { policy, readFailed } = await this.clientPolicyService.resolveWithMeta(
      sessionRealm,
      context.clientType,
    )

    if (readFailed) {
      this.logger.warn(
        `[AuthShared] client policy read failed at token issuance for ${sessionRealm}:${context.clientType}; refusing (fail-closed)`,
      )
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    // 不可满足的端策略必须在建 session / RT 之前拒绝（40122）：
    // - status=false 的端签出的会话在 access / refresh 都会被拦，登录只是骗客户端；
    // - native 端 require_cap=true 表示该载体没有 CAP 通道，签发后无法满足义务。
    if (!policy.status) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }
    if (!resolveCapabilityObligation(policy.clientType, policy.requireCap).satisfiable) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    const absoluteTtlSeconds = await this.clientPolicyService.resolveAbsoluteTtlSeconds(policy)
    const absoluteExpiresAt = AppDayjs().add(absoluteTtlSeconds, 'seconds').toDate()

    // 先按策略处理既有会话（拒绝由 generateRefreshToken 的现役行判定兜底）
    await this.authRefreshSharedService.applyNewLoginPolicy(payload.userId, deviceId, policy, em)

    // 1. create auth session（realm / clientType / 绝对上限随会话写入）
    const { sessionId, authSessionKey } = await this.authSessionService.createAuthSession(
      payload.userId,
      deviceId,
      sessionKey,
      {
        realm: sessionRealm,
        clientType: context.clientType,
        absoluteExpiresAt: absoluteExpiresAt.getTime(),
      },
    )

    // 认证后「会话加密 key」：所有登录方式（含 OPAQUE）统一由服务端签发独立随机 32B per-session
    // key（只进登录响应、不落库、不用于签名 / 校验；刷新与 MFA 轮换不重发；server-visible，非 E2E）。
    // OPAQUE client-only exportKey 仍留客户端，作为未来真 E2E 扩展（本轮不参与该字段）。
    const sessionExportKey = randomBytes(32).toString('base64url')

    // sessionKey 是会话签名派生根密钥（Redis 只存哈希、原文只回传给客户端一次）；
    // 打 sessionId 足以定位会话，打 key 等于把会话根密钥写进轮转日志。
    this.logger.log(
      `Auth Session created, sessionId: ${sessionId}, clientType: ${context.clientType}`,
    )

    // Redis 会话不是 PG 事务的一部分：创建后任何一步失败都要补偿删除本次新建的会话，
    // 否则留下 TTL 与 RT 同长的孤儿键；会话无法后移（RT session_id / AT sid 依赖它），
    // 故统一收口：失败即补偿删除并原样抛出，补偿失败只记 warn（孤儿键由定时清扫兜底）。
    try {
      // 2. generate access token with sid + av（授权版本号进 AT，JWT 层逐请求比对）
      // payload 的 av 是**角色组装之前**读取的（identity 登录 payload 组装点负责）。签 AT 前复读版本：若组装期间发生角色变更 INCR，旧角色不能配新 av，直接 40120 并删除刚建会话，让客户端重登。签完再复读一次兜住封装/签名窗口。
      const av = await this.cacheAuthzService.getVersion(payload.userId)
      if (payload.av !== undefined && payload.av !== av) {
        throw new WalnutAdminExceptionAuthzVersionStale()
      }
      const accessToken = await this.tokenService.generateJwtAccessToken({
        ...payload,
        realm: sessionRealm,
        ct: context.clientType,
        // UX hint only：策略要求 MFA 时客户端登录后直接进入验证 / 绑定引导；
        // 实际拒绝仍由 MFA guard 按实时策略执行（见 resolver 注释）。
        mfaSetupRequired: resolveMfaSetupRequiredByPolicy(policy),
        sid: sessionId,
        av,
      })
      if ((await this.cacheAuthzService.getVersion(payload.userId)) !== av) {
        throw new WalnutAdminExceptionAuthzVersionStale()
      }
      this.logger.log(`Access Token created`)

      // 3. generate refresh token jti with sid
      // 同设备已有现役 RT → 40109；外层补偿统一删除本次新建的会话再抛。
      const refreshTokenJti = await this.authRefreshSharedService.generateRefreshToken(
        payload.userId,
        deviceId,
        sessionId,
        em,
        {
          clientType: context.clientType,
          realm: sessionRealm,
          absoluteExpiresAt,
        },
      )
      // jti 就是刷新凭据、deviceId 是会话设备键：info 日志只留摘要（确定性可关联，
      // 无法从日志还原原文）。日志留存 14 天，原文等于把会话交给任何能读日志的人。
      this.logger.log(
        `Refresh Token JTI created, refreshTokenJti: ${digestLogIdentifier(refreshTokenJti)}`,
      )

      // 4. bind current device to user
      // user_device 写腿收进同一 PG 事务 —— refresh（步骤 3）与设备绑定
      // 联动原子提交/回滚，核心验收「登录 refresh + device 同事务」的最后一腿）
      const bindedDevice = await this.userDeviceSharedService.bindDeviceForUser(
        payload.userId,
        deviceId,
        em,
      )
      this.logger.log(`User Device bound, deviceId: ${digestLogIdentifier(bindedDevice.deviceId)}`)

      // 5. I3 方案②（L1）：完整登录 = 身份重新证明 ⇒ 按 lockCrossDevice 自动解锁。放在设备绑定之后（单设备分支要更新本设备行）；所有登录通道（OPAQUE / OTP / Google / GitHub / Gitee）都经过本方法，语义同构。
      // DuplicateSignIn 组合：同 (userId, deviceId) 有现役 RT 时步骤 3 已抛 40109，
      // 本步骤只在「换设备登录」或「先 signout 再登录」时可达 —— 都是真实的新凭据证明。登录链路全部挂请求事务或自有事务，输出腿的 after-commit 缓存写安全。
      await this.userLockService.unlockOnLoginSuccess(payload.userId, deviceId, em)

      // 6. /：写实时授权快照（登录 payload 本就是从 DB 实时组装的 membership）。
      // best-effort：写失败只降级为「JWT 层回退 AT payload」，不该让一次成功登录失败。
      try {
        await this.cacheAuthzService.setLiveSnapshot(payload.userId, {
          av,
          roleIds: payload.roleIds,
          roleNames: payload.roleNames,
          roleMode: payload.roleMode,
          currentRole: payload.currentRole ?? null,
          currentRoleName: payload.currentRoleName,
          mfaSetup: payload.mfaSetup,
          realm: sessionRealm,
        })
      } catch (error) {
        this.logger.warn(
          `Failed to write live authz snapshot for user ${payload.userId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }

      // 登录成功领域事件（会话/AT/RT/设备绑定全部完成之后）
      this.authAuditService.emit({
        type: WalnutAdminAuthAuditEvent.LOGIN,
        outcome: 'success',
        userId: payload.userId,
        realm: sessionRealm,
        clientType: context.clientType,
        deviceId,
        sessionId,
        reason: 'sign-in',
      })

      // clientType 是本次写入 RT 行的端类型 —— 登录端点据此判定响应体是否回 jti
      // （与轮换端点同一条 helper 口径）。sessionId 供登录端点绑定 per-session 凭据
      // （小程序 signKey）：不额外暴露任何 token 材料，只是刚创建会话的标识。
      return {
        accessToken,
        refreshTokenJti,
        clientType: context.clientType,
        authSessionKey: authSessionKey.toString('base64'),
        sessionExportKey,
        sessionId,
      }
    } catch (error) {
      await this.compensateIssuedSession(payload.userId, deviceId, sessionId)
      throw error
    }
  }

  /**
   * 补偿删除已创建的 Redis 会话（`generateAuthTokens` 失败路径 / 调用方事务回滚）。
   * best-effort：清理失败只记 warn，绝不掩盖原始业务错误；残留键由孤儿会话清扫兜底。
   */
  async compensateIssuedSession(
    userId: string,
    deviceId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      await this.authSessionService.revokeSession(userId, deviceId, sessionId)
    } catch (cleanupError) {
      this.logger.warn(
        `Failed to clean orphan session after sign-in failure: ${
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
        }`,
      )
    }
  }
}
