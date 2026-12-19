import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminClientContext } from '../client/client-context'
import { Injectable, Logger } from '@nestjs/common'
import { WalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import { WalnutAdminExceptionInternalServerError } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionServiceUnavailable } from '@walnut-server/exceptions/base/503'
import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionSignupBanned,
  WalnutAdminExceptionUserBannedToSignin,
  WalnutAdminExceptionWechatBindingConflict,
  WalnutAdminExceptionWechatPhoneRequired,
  WalnutAdminExceptionWechatRealmConflict,
} from '@walnut-server/exceptions/business/auth'
import {
  isLoginIdentityUsable,
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  SysUserSharedService,
  SysUserWechatRepositoryService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { AppTokenService } from '@walnut-server/token'
import { ClientType, LoginChannel, Realm, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { AuthPolicyService } from '../admission/auth-policy.service'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../audit/auth-audit.service'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { AuthSharedService } from '../shared/shared.service'
import { MiniAppSignService } from '../sign/miniapp-sign.service'
import { AuthSignoutService } from '../signout/signout.service'
import { WechatApiService } from './wechat-api.service'
import { maskWechatIdentifier, normalizeWechatPhone } from './wechat-phone.util'
import { WECHAT_BIND_TICKET_TTL_SECONDS, WechatTicketService } from './wechat-ticket.service'
import { WechatSettingService } from './wechat.setting.service'

const MINIAPP_CLIENT_TYPE: IWalnutAdminClientType = ClientType.MINIAPP
const APP_REALM: IWalnutAdminRealm = Realm.APP

/** 已绑定 openid 的登录 / 建号成功结果（AT/RT/signKey） */
export interface IWechatAuthBoundResult {
  status: 'bound'
  accessToken: string
  refreshToken: string
  /** 应用会话密钥（`authSessionKey`，不是微信 session_key） */
  sessionKey: string
  /** 所有登录方式统一返回的 per-session 加密 key（与 sessionKey 用途分离；见 AuthSuccessDTO） */
  sessionExportKey?: string
  clientType: IWalnutAdminClientType
  signKey: string
  signKeyId: string
  signKeyExpiresAt: number
}

export interface IWechatPhoneRequiredResult {
  status: 'phone_required'
  bindTicket: string
  bindTicketExpiresIn: number
}

export type IWechatLoginResult = IWechatAuthBoundResult | IWechatPhoneRequiredResult

export interface IWechatBindStatusResult {
  bound: boolean
  appId: string
  openidMasked: string | null
  unionidBound: boolean
  phoneMasked: string | null
  /** ISO 时间串（响应 DTO 是 string） */
  boundAt: string | null
}

interface IWechatIdentityContext {
  appId: string
  openid: string
  unionid: string | null
}

/**
 * 小程序微信登录 / 绑定领域服务（app realm）。
 *
 * 账号规则（计划 §2.6）：手机号是唯一建号依据（openid 只绑定、未绑定不建号）；
 * 自动合并只按手机号，openid/unionid 冲突一律 40133/40136 拒绝；新账号授予
 * `app-user`（SELF、零菜单）且需 `newUserSignup=1`。
 *
 * 事务：DB 写腿走 controller 的 `@WalnutTx()`（`em` 透传），手机号「查 → 建/绑」窗口
 * 用 `pg_advisory_xact_lock` 串行化，`uq_identity_login_hash` 是 DB 层兜底。
 */
@Injectable()
export class WechatAuthService {
  private readonly logger = new Logger(WechatAuthService.name)

  constructor(
    private readonly wechatApi: WechatApiService,
    private readonly tickets: WechatTicketService,
    private readonly setting: WechatSettingService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userShared: SysUserSharedService,
    private readonly identityRepo: SysUserIdentityRepositoryService,
    private readonly identityShared: SysUserIdentitySharedService,
    private readonly wechatRepo: SysUserWechatRepositoryService,
    private readonly authShared: AuthSharedService,
    private readonly miniAppSign: MiniAppSignService,
    private readonly clientPolicy: AuthClientPolicyService,
    private readonly tokenService: AppTokenService,
    // 账号安全撤销统一入口（revoke RT + av bump + 提交后清缓存；BE-05）
    private readonly authSignoutService: AuthSignoutService,
    private readonly authAudit: AuthAuditService,
    // 登录身份解析点：用户行 realm × 入口 realm（B2 前 40121，40137 落地后换码）
    private readonly authPolicyService: AuthPolicyService,
  ) {}

  // ─── 公共入口 ───────────────────────────────────────────────────────────────

  /**
   * `/auth/wechat/login`：code2Session → 查绑定。
   * 已绑定：直接签发 AT/RT/signKey；未绑定：只发 bindTicket（不建号、不发 token）。
   */
  async login(
    code: string,
    deviceId: string,
    clientContext: IWalnutAdminClientContext,
    em?: EntityManager,
  ): Promise<IWechatLoginResult> {
    await this.assertEnabled()

    const session = await this.wechatApi.code2Session(code)
    const appId = this.wechatApi.getAppId()
    const binding = await this.wechatRepo.findByAppIdAndOpenId(appId, session.openid, em)

    if (binding !== null) {
      const user = await this.userRepo.findUserByUserId(binding.userId, em)
      if (user === null) {
        this.logger.error(
          `wechat binding exists but user not found: userId=${binding.userId} (appId=${appId})`,
        )
        throw new WalnutAdminExceptionInternalServerError({
          errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_DATABASE,
        })
      }

      if (user.realm !== APP_REALM) {
        // 绑定指向非 app realm（如 admin）用户：按账号域冲突拒绝（40136）。
        // 这里**不能**先走 `assertEntryIdentity` —— 它会按入口 realm 不一致抛
        // 40121，遮蔽 40136。日志只打 userId / realm，不落 openid 原文。
        this.logger.warn(
          `wechat binding points to non-app realm user: userId=${user.id}, realm=${user.realm}`,
        )
        throw new WalnutAdminExceptionWechatRealmConflict()
      }

      return this.buildLoginResult(user.id, deviceId, clientContext, em, async () => {
        await this.wechatRepo.touchLastLogin(binding.id, em)
      })
    }

    // 未绑定：只发一次性票据；openid/unionid 只放进 Redis（键为 ticket 的 SHA-256）
    const bindTicket = await this.tickets.issue({
      appId,
      openid: session.openid,
      unionid: session.unionid ?? null,
      deviceId,
      clientType: MINIAPP_CLIENT_TYPE,
    })

    return {
      status: 'phone_required',
      bindTicket,
      bindTicketExpiresIn: WECHAT_BIND_TICKET_TTL_SECONDS,
    }
  }

  /**
   * `/auth/wechat/phone`：手机号 quick-verify code + bindTicket/loginCode → 查/绑/建。
   * 手机号必须由微信验证；一个 code 只能消费一次（微信保证，服务端不缓存）。
   */
  async phoneLogin(
    payload: { phoneCode: string; bindTicket?: string; loginCode?: string },
    deviceId: string,
    clientContext: IWalnutAdminClientContext,
    em: EntityManager,
  ): Promise<IWechatAuthBoundResult> {
    await this.assertEnabled()

    const identity = await this.resolveIdentityContext(payload, deviceId)

    const phoneInfo = await this.wechatApi.getPhoneNumber(payload.phoneCode, identity.openid)
    const normalized = normalizeWechatPhone(phoneInfo)
    const valueHash = this.identityShared.generateValueHash(normalized.loginValue)

    // 串行化「查 → 建/绑」窗口（事务级锁，随 controller 的 @WalnutTx 释放）
    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [valueHash])

    const identities = await this.identityRepo.findManyByValueHash(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      valueHash,
      em,
    )

    if (identities.length > 1) {
      this.logger.error(
        `data integrity: ${identities.length} phone identities share the same value hash`,
      )
      throw new WalnutAdminExceptionInternalServerError({
        errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_DATABASE,
      })
    }

    const phoneIdentity = identities[0]
    const existingBinding = await this.wechatRepo.findByAppIdAndOpenId(
      identity.appId,
      identity.openid,
      em,
    )

    // ── 手机号已属于某个用户 ────────────────────────────────────────────────
    if (phoneIdentity !== undefined) {
      const user = await this.userRepo.findUserByUserId(phoneIdentity.userId, em)
      if (user === null) {
        this.logger.error(
          `phone identity exists but user not found: userId=${phoneIdentity.userId}`,
        )
        throw new WalnutAdminExceptionInternalServerError({
          errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_DATABASE,
        })
      }

      if (user.realm !== APP_REALM) {
        // 手机号属于非 app realm（如 admin）用户：按账号域冲突拒绝（40136），
        // 不建号、不绑定。这里**不能**先走 `assertEntryIdentity` —— 它按
        // 「用户 realm × 入口 realm」不一致抛 40121，会让 40136 永远不可达。
        this.logger.warn(
          `wechat phone belongs to non-app realm user: userId=${user.id}, realm=${user.realm}`,
        )
        throw new WalnutAdminExceptionWechatRealmConflict()
      }

      if (!isLoginIdentityUsable(phoneIdentity, { requireVerified: true })) {
        throw new WalnutAdminExceptionUserBannedToSignin()
      }

      if (existingBinding !== null && existingBinding.userId !== user.id) {
        throw new WalnutAdminExceptionWechatBindingConflict({
          meta: { reason: 'openid-bound-to-other-user' },
        })
      }

      if (existingBinding === null) {
        await this.wechatRepo.bind(
          {
            userId: user.id,
            appId: identity.appId,
            openid: identity.openid,
            unionid: identity.unionid,
          },
          em,
        )
        this.emitAudit(WalnutAdminAuthAuditEvent.WECHAT_BIND, user.id, deviceId)
      } else {
        await this.wechatRepo.touchLastLogin(existingBinding.id, em)
      }

      return this.buildLoginResult(user.id, deviceId, clientContext, em)
    }

    // ── 手机号全新：openid 已绑定 → 拒绝（不自动换绑 / 合并）────────────────
    if (existingBinding !== null) {
      throw new WalnutAdminExceptionWechatBindingConflict({
        meta: { reason: 'openid-bound-phone-new' },
      })
    }

    // ── unionid 唯一指向一个 app 用户：把手机号绑到该用户（无歧义二次归并）──
    if (identity.unionid !== null) {
      const unionRows = await this.wechatRepo.findByUnionId(identity.unionid, em)
      const userIds = [...new Set(unionRows.map((row) => row.userId))]

      if (userIds.length > 1) {
        this.logger.warn(`wechat unionid maps to multiple users: count=${userIds.length}`)
        throw new WalnutAdminExceptionWechatBindingConflict({
          meta: { reason: 'unionid-ambiguous' },
        })
      }

      if (userIds.length === 1) {
        const userId = userIds[0] as string
        const user = await this.userRepo.findUserByUserId(userId, em)
        if (user === null) {
          throw new WalnutAdminExceptionInternalServerError({
            errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_DATABASE,
          })
        }
        if (user.realm !== APP_REALM) {
          // unionid 归并命中非 app realm（如 admin）用户：同样按 40136 拒绝。
          // 不能先走 `assertEntryIdentity`（40121 会遮蔽 40136）；日志只打
          // userId / realm，不落 openid / unionid 原文。
          this.logger.warn(
            `wechat unionid points to non-app realm user: userId=${user.id}, realm=${user.realm}`,
          )
          throw new WalnutAdminExceptionWechatRealmConflict()
        }

        // `uq_identity (user_id, type, purpose)` 只允许一个 login 手机号：
        // 该用户已有手机号时，unionid 归并等于「静默换绑」，与 §2.6「不自动换绑」冲突。
        // 换绑必须走 `/phone/change` 的 step-up，这里按冲突拒绝。
        if (
          (await this.identityShared.findIdentity(
            user.id,
            WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
            WalnutAdminConstSysUserIdentityPurpose.LOGIN,
            em,
          )) !== null
        ) {
          throw new WalnutAdminExceptionWechatBindingConflict({
            meta: { reason: 'unionid-user-has-phone' },
          })
        }

        await this.createPhoneIdentity(user.id, normalized, identity.appId, em)
        await this.wechatRepo.bind(
          {
            userId: user.id,
            appId: identity.appId,
            openid: identity.openid,
            unionid: identity.unionid,
          },
          em,
        )
        this.emitAudit(WalnutAdminAuthAuditEvent.WECHAT_BIND, user.id, deviceId)

        return this.buildLoginResult(user.id, deviceId, clientContext, em)
      }
    }

    // ── 新账号（仅 app realm；手机号已由微信验证）───────────────────────────
    if (!(await this.setting.isNewUserSignupEnabled())) {
      throw new WalnutAdminExceptionSignupBanned()
    }

    const newUserPayload =
      await this.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        {},
        deviceId,
        em,
        MINIAPP_CLIENT_TYPE,
      )

    await this.assertEntryIdentity(
      newUserPayload.userId,
      newUserPayload.realm ?? APP_REALM,
      clientContext,
    )

    await this.createPhoneIdentity(newUserPayload.userId, normalized, identity.appId, em)
    await this.wechatRepo.bind(
      {
        userId: newUserPayload.userId,
        appId: identity.appId,
        openid: identity.openid,
        unionid: identity.unionid,
      },
      em,
    )
    this.emitAudit(WalnutAdminAuthAuditEvent.WECHAT_BIND, newUserPayload.userId, deviceId)

    const tokens = await this.generateTokens(newUserPayload.userId, deviceId, clientContext, em)
    return {
      status: 'bound',
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      sessionKey: tokens.sessionKey,
      ...(tokens.sessionExportKey === undefined
        ? {}
        : { sessionExportKey: tokens.sessionExportKey }),
      clientType: tokens.clientType,
      signKey: tokens.signKey,
      signKeyId: tokens.signKeyId,
      signKeyExpiresAt: tokens.signKeyExpiresAt,
    }
  }

  /**
   * `/auth/wechat/bind`：已登录 + 当前手机号 quick-verify（step-up）+ 新微信 loginCode。
   * openid 已被他人绑定 → 40133；同号多微信允许。
   */
  async bind(
    userId: string,
    payload: { loginCode: string; phoneCode: string },
    deviceId: string,
    em: EntityManager,
  ): Promise<IWechatBindStatusResult> {
    await this.assertEnabled()
    await this.assertAppRealmUser(userId, em)

    const session = await this.wechatApi.code2Session(payload.loginCode)
    const appId = this.wechatApi.getAppId()

    await this.assertStepUpByCurrentPhone(userId, payload.phoneCode, session.openid, em)

    const existing = await this.wechatRepo.findByAppIdAndOpenId(appId, session.openid, em)
    if (existing !== null) {
      if (existing.userId !== userId) {
        throw new WalnutAdminExceptionWechatBindingConflict({
          meta: { reason: 'openid-bound-to-other-user' },
        })
      }
      return this.getStatus(userId, em)
    }

    await this.wechatRepo.bind(
      {
        userId,
        appId,
        openid: session.openid,
        unionid: session.unionid ?? null,
      },
      em,
    )
    this.emitAudit(WalnutAdminAuthAuditEvent.WECHAT_BIND, userId, deviceId)

    return this.getStatus(userId, em)
  }

  /**
   * `/auth/wechat/unbind`：step-up 当前手机号后删除该用户的微信绑定，并撤销全部会话
   * （防止被解绑的微信继续用旧 AT）。
   */
  async unbind(
    userId: string,
    phoneCode: string,
    deviceId: string,
    em: EntityManager,
  ): Promise<boolean> {
    await this.assertEnabled()
    await this.assertAppRealmUser(userId, em)
    await this.assertStepUpByCurrentPhone(userId, phoneCode, undefined, em)

    const bindings = await this.wechatRepo.findByUserId(userId, em)
    if (bindings.length === 0) {
      return false
    }

    for (const binding of bindings) {
      await this.wechatRepo.unbind(binding.appId, binding.openid, em)
    }

    // BE-05：解绑 = 账号安全事件，走与 signout security-policy 完全一致的撤销语义
    // （同事务撤全部 RT 行 + av INCR；Redis 会话 / 权限 / MFA 清理在提交后执行，
    // 事务回滚不会提前删掉旧会话）。
    await this.authSignoutService.doSignout(
      userId,
      { trigger: 'security-policy', revokeReason: WalnutAdminConstRevokeRTType.userKickOther },
      em,
    )
    this.emitAudit(WalnutAdminAuthAuditEvent.WECHAT_UNBIND, userId, deviceId)

    return true
  }

  /**
   * `/auth/wechat/phone/change`：新手机号 quick-verify + 已绑定 openid 的 loginCode
   * （或旧手机号 code）。更新 phone identity、全端下线，并为当前设备签发新 AT/RT/signKey。
   */
  async changePhone(
    userId: string,
    payload: { newPhoneCode: string; loginCode?: string; oldPhoneCode?: string },
    deviceId: string,
    clientContext: IWalnutAdminClientContext,
    em: EntityManager,
  ): Promise<IWechatAuthBoundResult> {
    await this.assertEnabled()
    await this.assertAppRealmUser(userId, em)

    const appId = this.wechatApi.getAppId()
    let openid: string | undefined

    if (payload.loginCode !== undefined) {
      const session = await this.wechatApi.code2Session(payload.loginCode)
      openid = session.openid
      const binding = await this.wechatRepo.findByAppIdAndOpenId(appId, session.openid, em)
      if (binding === null || binding.userId !== userId) {
        throw new WalnutAdminExceptionWechatBindingConflict({
          meta: { reason: 'login-code-not-bound-to-user' },
        })
      }
    } else if (payload.oldPhoneCode !== undefined) {
      await this.assertStepUpByCurrentPhone(userId, payload.oldPhoneCode, undefined, em)
    } else {
      throw new WalnutAdminExceptionWechatPhoneRequired()
    }

    const phoneInfo = await this.wechatApi.getPhoneNumber(payload.newPhoneCode, openid)
    const normalized = normalizeWechatPhone(phoneInfo)
    const valueHash = this.identityShared.generateValueHash(normalized.loginValue)

    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [valueHash])

    const identities = await this.identityRepo.findManyByValueHash(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      valueHash,
      em,
    )

    if (identities.length > 1) {
      throw new WalnutAdminExceptionInternalServerError({
        errCode: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_DATABASE,
      })
    }

    const existing = identities[0]
    if (existing !== undefined && existing.userId !== userId) {
      throw new WalnutAdminExceptionWechatBindingConflict({
        meta: { reason: 'phone-bound-to-other-user' },
      })
    }

    // 换绑是**更新**当前用户的唯一 login 手机号行（`uq_identity (user_id, type, purpose)`）：
    // 直接 `createIdentity` 在「新号尚未被任何人使用」这一最常见分支会撞唯一键（实测 40000）。
    await this.upsertPhoneIdentity(userId, normalized, appId, em)

    // BE-05：换绑 = 全端下线（与 signout security-policy 同语义：撤全部 RT 行 + av INCR +
    // 提交后清会话 / 权限 / MFA 缓存），随后为当前设备签发新会话。旧 Redis 会话清理
    // 走 after-commit，且保留本次新会话 sid —— reject 策略失败 / 事务回滚时旧会话不被误删。
    const preserveSessionIds = new Set<string>()
    await this.authSignoutService.doSignout(
      userId,
      { trigger: 'security-policy', revokeReason: WalnutAdminConstRevokeRTType.updatePhoneNumber },
      em,
      { preserveSessionIds },
    )
    this.emitAudit(WalnutAdminAuthAuditEvent.WECHAT_PHONE_CHANGE, userId, deviceId)

    const issued = await this.generateTokens(userId, deviceId, clientContext, em)
    preserveSessionIds.add(issued.sessionId)
    return {
      status: 'bound',
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      sessionKey: issued.sessionKey,
      ...(issued.sessionExportKey === undefined
        ? {}
        : { sessionExportKey: issued.sessionExportKey }),
      clientType: issued.clientType,
      signKey: issued.signKey,
      signKeyId: issued.signKeyId,
      signKeyExpiresAt: issued.signKeyExpiresAt,
    }
  }

  /** `/auth/wechat/status`：绑定状态（只回掩码，不回完整 openid / 手机号） */
  async getStatus(userId: string, em?: EntityManager): Promise<IWechatBindStatusResult> {
    const appId = this.wechatApi.getAppId()
    const bindings = await this.wechatRepo.findByUserId(userId, em)
    const identity = await this.identityShared.findIdentity(
      userId,
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      em,
    )

    return {
      bound: bindings.length > 0,
      appId,
      openidMasked: bindings[0] === undefined ? null : maskWechatIdentifier(bindings[0].openid),
      unionidBound: bindings.some((binding) => binding.unionid !== null),
      phoneMasked: identity?.maskedValue ?? null,
      boundAt: bindings[0]?.createdAt.toISOString() ?? null,
    }
  }

  // ─── 内部：身份解析 / step-up / 建号 ───────────────────────────────────────

  /**
   * `/phone` 的 openid 来源：bindTicket 优先；两者都给时校验 openid 一致。
   * 缺失两者 → 40099（请求参数错误）。
   */
  private async resolveIdentityContext(
    payload: { bindTicket?: string; loginCode?: string },
    deviceId: string,
  ): Promise<IWechatIdentityContext> {
    if (payload.bindTicket !== undefined) {
      const ticket = await this.tickets.consume(payload.bindTicket, {
        deviceId,
        clientType: MINIAPP_CLIENT_TYPE,
      })

      if (payload.loginCode !== undefined) {
        const session = await this.wechatApi.code2Session(payload.loginCode)
        if (session.openid !== ticket.openid) {
          throw new WalnutAdminExceptionWechatBindingConflict({
            meta: { reason: 'ticket-login-code-openid-mismatch' },
          })
        }
      }

      return {
        appId: ticket.appId,
        openid: ticket.openid,
        unionid: ticket.unionid,
      }
    }

    if (payload.loginCode !== undefined) {
      const session = await this.wechatApi.code2Session(payload.loginCode)
      return {
        appId: this.wechatApi.getAppId(),
        openid: session.openid,
        unionid: session.unionid ?? null,
      }
    }

    throw new WalnutAdminExceptionRequestDataError('bindTicket or loginCode is required')
  }

  /**
   * Step-up：phone code 必须属于当前用户的 phone identity。
   * 不匹配 → 40134（需要手机号验证），不写任何绑定。
   */
  private async assertStepUpByCurrentPhone(
    userId: string,
    phoneCode: string,
    openid: string | undefined,
    em: EntityManager,
  ): Promise<void> {
    const phoneInfo = await this.wechatApi.getPhoneNumber(phoneCode, openid)
    const normalized = normalizeWechatPhone(phoneInfo)
    const valueHash = this.identityShared.generateValueHash(normalized.loginValue)

    const identities = await this.identityRepo.findManyByValueHash(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      valueHash,
      em,
    )

    if (identities.length !== 1 || identities[0]?.userId !== userId) {
      throw new WalnutAdminExceptionWechatPhoneRequired()
    }
  }

  private identityMetadata(appId: string, countryCode: string) {
    return {
      source: 'wechat-miniapp',
      appId,
      countryCode,
    }
  }

  private async createPhoneIdentity(
    userId: string,
    normalized: { loginValue: string; countryCode: string },
    appId: string,
    em: EntityManager,
  ) {
    const prepared = this.identityShared.prepareIdentityValue(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      normalized.loginValue,
    )

    return this.identityRepo.createIdentity(
      {
        userId,
        type: WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
        purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
        value: prepared.value,
        valueHash: prepared.valueHash,
        maskedValue: prepared.maskedValue,
        verified: true,
        verifiedAt: new Date(),
        isPrimary: true,
        status: true,
        metadata: this.identityMetadata(appId, normalized.countryCode),
      },
      em,
    )
  }

  /**
   * 换绑写腿：按 `(user_id, type, purpose)` upsert（`uq_identity` 唯一键）。
   * 与 `createPhoneIdentity` 的差异只有「已存在则替换 value/hash/mask」——
   * 换绑的目标是同一行，不是再挂第二行。
   */
  private async upsertPhoneIdentity(
    userId: string,
    normalized: { loginValue: string; countryCode: string },
    appId: string,
    em: EntityManager,
  ) {
    const prepared = this.identityShared.prepareIdentityValue(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      normalized.loginValue,
    )

    return this.identityRepo.upsertIdentity(
      {
        userId,
        type: WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
        purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
        value: prepared.value,
        valueHash: prepared.valueHash,
        maskedValue: prepared.maskedValue,
        verified: true,
        verifiedAt: new Date(),
        isPrimary: true,
        status: true,
        metadata: this.identityMetadata(appId, normalized.countryCode),
      },
      em,
    )
  }

  // ─── 内部：token / signKey ─────────────────────────────────────────────────

  /**
   * 登录成功后的统一出口：按用户实时重建 payload（校验 status + 角色），
   * 再签发会话 token 与 per-session signKey。
   */
  private async buildLoginResult(
    userId: string,
    deviceId: string,
    clientContext: IWalnutAdminClientContext,
    em: EntityManager | undefined,
    beforeTokens?: () => Promise<void>,
  ): Promise<IWechatAuthBoundResult> {
    if (beforeTokens !== undefined) {
      await beforeTokens()
    }

    const issued = await this.generateTokens(userId, deviceId, clientContext, em)
    return {
      status: 'bound',
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      sessionKey: issued.sessionKey,
      ...(issued.sessionExportKey === undefined
        ? {}
        : { sessionExportKey: issued.sessionExportKey }),
      clientType: issued.clientType,
      signKey: issued.signKey,
      signKeyId: issued.signKeyId,
      signKeyExpiresAt: issued.signKeyExpiresAt,
    }
  }

  private async generateTokens(
    userId: string,
    deviceId: string,
    clientContext: IWalnutAdminClientContext,
    em: EntityManager | undefined,
  ) {
    const user = await this.userRepo.findUserByUserId(userId, em)
    if (user === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    // 登录入口的策略行收窄（status / allowed_login_channels）在签发前统一执行；
    // 已绑定 / 手机号归属 / unionid 归并 / 换绑重签都经此路径。
    await this.assertEntryIdentity(userId, user.realm ?? APP_REALM, clientContext)

    const payload = await this.userShared.getAccessTokenPayloadWhenUserExisted(
      user,
      deviceId,
      em,
      MINIAPP_CLIENT_TYPE,
    )

    const tokens = await this.authShared.generateAuthTokens(
      payload,
      deviceId,
      em,
      undefined,
      clientContext,
    )

    try {
      const signKeyTtl = await this.resolveSignKeyTtl()
      const sign = await this.miniAppSign.issue({
        userId,
        deviceId,
        sessionId: tokens.sessionId,
        ttlSeconds: signKeyTtl,
      })

      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshTokenJti,
        sessionKey: tokens.authSessionKey,
        ...(tokens.sessionExportKey === undefined
          ? {}
          : { sessionExportKey: tokens.sessionExportKey }),
        clientType: tokens.clientType,
        signKey: sign.signKey,
        signKeyId: sign.signKeyId,
        signKeyExpiresAt: sign.expiresAt,
        /** 仅内部使用（换绑保留新会话键）；不进入 wire 响应 */
        sessionId: tokens.sessionId,
      }
    } catch (error) {
      // BE-18：signKey 签发失败会让 controller 事务回滚（RT 行 / 设备绑定回滚），
      // 但已写入的 Redis 会话不在事务内 —— 必须补偿删除本次新建的会话。
      await this.authShared.compensateIssuedSession(userId, deviceId, tokens.sessionId)
      throw error
    }
  }

  /** signKey TTL = min(刷新 TTL, 会话绝对上限) —— 不越过会话的绝对寿命 */
  private async resolveSignKeyTtl(): Promise<number> {
    const policy = await this.clientPolicy.resolve(APP_REALM, MINIAPP_CLIENT_TYPE)
    const absoluteTtl = await this.clientPolicy.resolveAbsoluteTtlSeconds(policy)
    return Math.min(this.tokenService.getRefreshTokenExpireSeconds(), absoluteTtl)
  }

  // ─── 内部：守卫 ─────────────────────────────────────────────────────────────

  private async assertEnabled(): Promise<void> {
    if (await this.setting.isAuthEnabled()) {
      return
    }

    throw new WalnutAdminExceptionServiceUnavailable({
      errCode: WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
    })
  }

  /**
   * 登录入口的通道矩阵：WECHAT 只服务 app，且载体必须允许 app。
   * 新账号按 miniapp 的注册域建号（app），正常路径恒通过；策略行 status /
   * allowed_login_channels 拒绝或读失败按 40122 fail-closed。
   */
  private async assertEntryIdentity(
    userId: string,
    userRealm: IWalnutAdminRealm,
    clientContext: IWalnutAdminClientContext,
  ): Promise<void> {
    await this.authPolicyService.assertLoginEntryAllowed({
      userRealm,
      clientType: clientContext.clientType,
      channel: LoginChannel.WECHAT,
      userId,
    })
  }

  /**
   * 绑定 / 解绑 / 换绑只服务 app realm 用户：这些端点只要求 JWT，入口声明不是权威值；
   * admin-web AT 走到这里会把 `sys_user_wechat` 挂到管理员账号上（该 openid 之后固定
   * 40136/40133，`/unbind` 还会撤销管理员全部会话）。按账号域拒绝（40122）。
   */
  private async assertAppRealmUser(userId: string, em?: EntityManager): Promise<void> {
    const user = await this.userRepo.findUserByUserId(userId, em)

    if (user === null) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    if (user.realm !== APP_REALM) {
      this.logger.warn(`wechat endpoint denied for non-app realm user: userId=${userId}`)
      throw new WalnutAdminExceptionClientNotAllowed()
    }
  }

  private emitAudit(
    type:
      | typeof WalnutAdminAuthAuditEvent.WECHAT_BIND
      | typeof WalnutAdminAuthAuditEvent.WECHAT_UNBIND
      | typeof WalnutAdminAuthAuditEvent.WECHAT_PHONE_CHANGE,
    userId: string,
    deviceId: string,
  ): void {
    this.authAudit.emit({
      type,
      outcome: 'success',
      userId,
      realm: APP_REALM,
      clientType: MINIAPP_CLIENT_TYPE,
      deviceId,
      reason: type,
    })
  }
}
