import type { SysUserEntity } from '@walnut-server/identity'
import type { IOpaqueIdentifierType, IWalnutAdminClientType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IAuthLoginAttemptGuard } from '../../../auth.ports'
import type { IWalnutAdminClientContext } from '../../client/client-context'
import { createHash } from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import * as opaque from '@serenity-kit/opaque'
import { AppTechCacheOpaqueService } from '@walnut-server/cache'
import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionIdentityRealmConflict,
  WalnutAdminExceptionInvalidCredential,
} from '@walnut-server/exceptions/business/auth'
import {
  isLoginIdentityUsable,
  isOpaquePasswordMetadataCompatible,
  resolveOpaquePasswordStatus,
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  SysUserSharedService,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import {
  DefaultClientType,
  DefaultRealm,
  LoginChannel,
  OpaqueIdentifierType,
} from '@walnut/contract'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD } from '../../../auth.ports'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthOpaqueCoreService } from '../core/opaque.core.service'
import { attachOpaqueAuditMeta, opaqueAuditIdentifier } from '../shared/opaque.audit'

/**
 * 与 core 里假读腿相同的 nil uuid（查一个恒不存在的用户，保证等时 DB 读次数）。
 */
const OPAQUE_DUMMY_USER_ID = '00000000-0000-0000-0000-000000000000'

function markIdentifierLockFailure<T extends Error>(error: T): T {
  ;(error as T & { countTowardsIdentifierLock?: boolean }).countTowardsIdentifierLock = true
  return error
}

function isCredentialValidationFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes('Error in validating credentials')
}

/** 自动识别输入形态：含 `@` → email；手机号形态 → sms；其余 → userName */
export function detectOpaqueIdentifierType(identifier: string): IOpaqueIdentifierType {
  if (identifier.includes('@')) {
    return OpaqueIdentifierType.EMAIL
  }

  if (/^\+?\d[\d\s-]{7,}$/.test(identifier)) {
    return OpaqueIdentifierType.SMS
  }

  return OpaqueIdentifierType.USER_NAME
}

function fakeIdentifierOf(type: IOpaqueIdentifierType, identifier: string): string {
  return `opaque-fake-${createHash('sha256').update(`${type}:${identifier}`).digest('hex')}`
}

/**
 * 统一 OPAQUE 登录（admin + app 共用）：
 * - start 支持 userName / 已验证邮箱 / 已验证手机号解析到账号，返回 canonical userName；
 * - finish 用 canonical userName 完成 OPAQUE 握手，口令证明通过后走统一准入策略
 *   （`assertLoginEntryAllowed`：载体 / 通道 → 40137；策略行关闭 / 读失败 → 40122）
 *   再签发 token；
 * - 未知标识 / 停用 / 无口令行 / legacy app-password / 未知格式一律等时假计算后 40103。
 */
@Injectable()
export class AuthOpaqueLoginService {
  private readonly logger = new Logger(AuthOpaqueLoginService.name)

  constructor(
    private readonly opaqueCacheService: AppTechCacheOpaqueService,
    private readonly opaqueCoreService: AuthOpaqueCoreService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userIdentityRepo: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly userSharedService: SysUserSharedService,
    private readonly authPolicyService: AuthPolicyService,
    @Inject(WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD)
    private readonly loginAttemptGuard: IAuthLoginAttemptGuard,
  ) {}

  /**
   * 解析登录输入 → canonical userName + 活跃账号。
   * 邮箱 / 手机号走 `findLoginIdentity`（canonical → alias → legacy）并要求 identity
   * `status=true` + `verified=true`；账号本身 `status=true`。未命中返回 null（不抛枚举错误）。
   */
  private async resolveIdentifier(
    identifier: string,
    identifierType: IOpaqueIdentifierType,
    em: EntityManager,
  ): Promise<{ user: SysUserEntity; canonical: string } | null> {
    if (identifierType === OpaqueIdentifierType.USER_NAME) {
      const user = await this.userRepo.findUserByUserName(identifier, em)
      if (user === null || !user.status || user.userName === null || user.userName === '') {
        return null
      }
      return { user, canonical: user.userName }
    }

    const identityType =
      identifierType === OpaqueIdentifierType.EMAIL
        ? WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS
        : WalnutAdminConstSysUserIdentityType.PHONE_NUMBER

    // 规范化与登录链同一 adapter：非法邮箱/手机号 → 40099（不落缓存 / 不建号）
    const normalized = this.userIdentitySharedService.normalizeLoginValue(identityType, identifier)
    const found = await this.userIdentitySharedService.findLoginIdentity(
      identityType,
      normalized,
      em,
    )

    if (found !== null && isLoginIdentityUsable(found.identity, { requireVerified: true })) {
      const user = await this.userRepo.findUserByUserId(found.identity.userId, em)
      if (user !== null && user.status && user.userName !== null && user.userName !== '') {
        return { user, canonical: user.userName }
      }
      return null
    }

    // 等时：未命中 / 身份不可用时补一次同形 user 读（恒不存在的 nil uuid）
    await this.userRepo.findUserByUserId(OPAQUE_DUMMY_USER_ID, em)
    return null
  }

  /** 统一 OPAQUE 登录 start：返回 `{ start, identifier }`，identifier 恒为 canonical userName */
  async startLogin(
    input: {
      identifier: string
      identifierType?: IOpaqueIdentifierType
      start: string
    },
    deviceId: string,
    em: EntityManager,
  ): Promise<{ start: string; identifier: string }> {
    const identifier = input.identifier.trim()
    const identifierType = input.identifierType ?? detectOpaqueIdentifierType(identifier)
    const resolved = await this.resolveIdentifier(identifier, identifierType, em)

    if (resolved === null) {
      const fakeIdentifier = fakeIdentifierOf(identifierType, identifier)
      // 假路径：固定摘要作为 cache key / OPAQUE identifier，仍跑等时计算与等量写
      await this.opaqueCoreService.startLoginResolved({
        user: null,
        cacheIdentifier: fakeIdentifier,
        userIdentifier: fakeIdentifier,
        logIdentifier: fakeIdentifier,
        startLoginRequest: input.start,
        deviceId,
        em,
      })
      // core 对未解析用户必抛 40103；防御性兜底（类型上不可达）
      throw new WalnutAdminExceptionInvalidCredential()
    }

    const start = await this.opaqueCoreService.startLoginResolved({
      user: resolved.user,
      cacheIdentifier: resolved.canonical,
      userIdentifier: resolved.canonical,
      logIdentifier: resolved.canonical,
      startLoginRequest: input.start,
      deviceId,
      em,
    })

    return { start, identifier: resolved.canonical }
  }

  /**
   * 统一 OPAQUE 登录 finish：验口令 → 入口策略 → 签发 AT/RT（cookie 由 controller 种，
   * body 限 body 通道按 RT 行 client_type 决定）。
   */
  async finishLogin(
    input: { userName: string; finish: string },
    deviceId: string,
    clientType: IWalnutAdminClientType | undefined,
    ip: string,
    em: EntityManager,
    clientContext?: IWalnutAdminClientContext,
  ) {
    const userName = input.userName
    let user: SysUserEntity | null = null

    const auditOf = (countTowardsIdentifierLock = false) => {
      const auditIdentifier = opaqueAuditIdentifier(user?.userName ?? userName, user?.realm)
      return {
        realm: user?.realm,
        userId: user?.id,
        userName: user?.userName ?? undefined,
        identifier: auditIdentifier,
        countTowardsIdentifierLock,
      }
    }

    // identifier + 来源 IP 的失败锁定 —— 在读取 handshake 状态之前收敛
    try {
      await this.loginAttemptGuard.assertIdentifierNotLocked(userName, ip)
    } catch (error) {
      if (error !== null && typeof error === 'object') {
        attachOpaqueAuditMeta(error, auditOf())
      }
      throw error
    }

    const serverLoginState = await this.opaqueCacheService.getOpaqueServerStateCache(
      userName,
      deviceId,
    )
    if (isNil(serverLoginState)) {
      throw attachOpaqueAuditMeta(new WalnutAdminExceptionInvalidCredential(), auditOf())
    }

    user = await this.userRepo.findUserByUserName(userName, em)
    if (!user || !user.status) {
      throw attachOpaqueAuditMeta(
        markIdentifierLockFailure(new WalnutAdminExceptionInvalidCredential()),
        auditOf(true),
      )
    }

    const effectiveClientType = clientType ?? DefaultClientType

    try {
      // 纵深格式门禁：即便 server state 在 start 后残留，legacy / 未知格式或不可用口令行
      // 也不得完成 finish（不按 OPAQUE 读取）。
      const passwordRow = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
        user.id,
        'password',
        'login',
        em,
      )
      if (
        !isLoginIdentityUsable(passwordRow, { requireVerified: true }) ||
        !isOpaquePasswordMetadataCompatible(passwordRow?.metadata)
      ) {
        throw new WalnutAdminExceptionInvalidCredential()
      }

      const { sessionKey } = opaque.server.finishLogin({
        finishLoginRequest: input.finish,
        serverLoginState,
        identifiers: {
          client: user.userName!,
          server: this.opaqueCoreService.getAppName(),
        },
      })

      // 口令已证明后才做登录入口判定：静态载体/通道 → 40137；策略行 status /
      // allowed_login_channels / 读取失败 → 40122 fail-closed（在签发 token 之前）。
      await this.authPolicyService.assertLoginEntryAllowed({
        userRealm: user.realm ?? DefaultRealm,
        clientType: effectiveClientType,
        channel: LoginChannel.OPAQUE,
        userId: user.id,
      })

      await this.opaqueCacheService.setOpaqueSessionKeyCache(userName, deviceId, sessionKey)

      const payload = await this.userSharedService.getAccessTokenPayloadWhenUserExisted(
        user,
        deviceId,
        em,
        effectiveClientType,
      )

      try {
        await this.loginAttemptGuard.clearIdentifierFailures(userName, ip)
      } catch (error) {
        this.logger.warn(
          `OPAQUE login clear identifier failures failed, userName: ${digestLogIdentifier(userName)}, error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }

      const tokens = await this.opaqueCoreService.finishLogin(payload, deviceId, em, clientContext)

      return { tokens, payload }
    } catch (error: any) {
      if (
        error instanceof WalnutAdminExceptionClientNotAllowed ||
        error instanceof WalnutAdminExceptionIdentityRealmConflict
      ) {
        attachOpaqueAuditMeta(error, auditOf())
        throw error
      }

      this.logger.error(
        `OPAQUE login finish failed, userName: ${digestLogIdentifier(userName)}, error: ${error}`,
      )

      const invalid = new WalnutAdminExceptionInvalidCredential()
      const credentialFailure = isCredentialValidationFailure(error)
      if (credentialFailure) {
        markIdentifierLockFailure(invalid)
      }
      throw attachOpaqueAuditMeta(invalid, auditOf(credentialFailure))
    } finally {
      await this.opaqueCacheService.delOpaqueServerStateCache(userName, deviceId)
    }
  }

  /** 当前用户口令状态（set / usable / resetRequired）；legacy app-password 行 → resetRequired */
  async getPasswordStatus(userId: string, em?: EntityManager) {
    const row = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
      userId,
      'password',
      'login',
      em,
    )
    return resolveOpaquePasswordStatus(row)
  }
}
