import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { IAuthLoginAttemptGuard } from '../../../auth.ports'
import { Inject, Injectable, Logger } from '@nestjs/common'
import * as opaque from '@serenity-kit/opaque'
import { AppTechCacheOpaqueService } from '@walnut-server/cache'
import {
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionIdentityRealmConflict,
  WalnutAdminExceptionInvalidCredential,
} from '@walnut-server/exceptions/business/auth'
import { SysUserRepositoryService, SysUserSharedService } from '@walnut-server/identity'
import { DefaultClientType, DefaultRealm, LoginChannel } from '@walnut/contract'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD } from '../../../auth.ports'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthOpaqueCoreService } from '../core/opaque.core.service'

/** 给 40103 打「计入 identifier 锁定」标记：只有真正的凭据校验失败才允许调用。 */
function markIdentifierLockFailure<T extends Error>(error: T): T {
  ;(error as T & { countTowardsIdentifierLock?: boolean }).countTowardsIdentifierLock = true
  return error
}

/**
 * OPAQUE server 只有在**凭据校验**失败时抛这条（格式/解码错误是另一类 message）。
 * 用于把「口令错误」与「handshake 状态缺失 / base64 垃圾 / 参数类型错」分开。
 */
function isCredentialValidationFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes('Error in validating credentials')
}

/**
 * OPAQUE (Oblivious Pseudorandom Function) authentication service
 * Implements password-authenticated key exchange protocol that never exposes passwords to the server
 */
@Injectable()
export class AuthOpaqueUserService {
  private readonly logger = new Logger(AuthOpaqueUserService.name)

  constructor(
    private readonly opaqueCacheService: AppTechCacheOpaqueService,

    private readonly sysUserSharedService: SysUserSharedService,
    private readonly opaqueCoreService: AuthOpaqueCoreService,
    private readonly userRepo: SysUserRepositoryService,
    @Inject(WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD)
    private readonly loginAttemptGuard: IAuthLoginAttemptGuard,
    private readonly authPolicyService: AuthPolicyService,
  ) {}

  /**
   * Validate OPAQUE user credentials (Step 2 of 2)
   * Completes the OPAQUE login flow by verifying client's finish request
   */
  async validateOpaqueUser(
    userName: string,
    finishLoginRequest: string,
    deviceId: string,
    clientType?: IWalnutAdminClientType,
    ip = '',
    allowedRealms?: readonly IWalnutAdminRealm[],
  ) {
    // identifier + 来源 IP 的失败锁定 —— 在读取 handshake 状态之前收敛。
    // 全局 identifier count 只用于告警/CAP；一个 IP 的攻击不会锁死其他 IP 的受害者。
    await this.loginAttemptGuard.assertIdentifierNotLocked(userName, ip)

    // Retrieve and atomically consume cached server login state (GETDEL):
    // concurrent finishes on the same state across instances → only one proceeds.
    const serverLoginState = await this.opaqueCacheService.takeOpaqueServerStateCache(
      userName,
      deviceId,
    )
    if (isNil(serverLoginState)) {
      // 没走过 /start 的 finish 不是凭据猜测（匿名可打），不计入账号锁定
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // Find user again to ensure they still exist
    const user = await this.userRepo.findUserByUserName(userName)
    if (!user) {
      // 未知用户属于凭据失败（任务口径）；账号本身不存在，不存在被锁的受害者
      throw markIdentifierLockFailure(new WalnutAdminExceptionInvalidCredential())
    }

    try {
      // Server completes login verification and derives shared session key
      const { sessionKey } = opaque.server.finishLogin({
        finishLoginRequest,
        serverLoginState,
        identifiers: {
          client: user.userName!,
          server: this.opaqueCoreService.getAppName(),
        },
      })

      // 过渡兼容别名只服务 admin realm：口令证明通过后才发现跨域账号 → 40137，
      // 但不泄漏账号存在性（口令未证明前一律 40103）。
      if (allowedRealms !== undefined && !allowedRealms.includes(user.realm ?? DefaultRealm)) {
        throw new WalnutAdminExceptionIdentityRealmConflict()
      }

      // 口令已证明后才做登录入口判定：静态载体/通道 → 40137；策略行 status /
      // allowed_login_channels 收窄或读失败 → 40122（fail-closed，不留给签发层）。
      await this.authPolicyService.assertLoginEntryAllowed({
        userRealm: user.realm ?? DefaultRealm,
        clientType: clientType ?? DefaultClientType,
        channel: LoginChannel.OPAQUE,
        userId: user.id,
      })

      // Cache session key temporarily for final token generation step
      await this.opaqueCacheService.setOpaqueSessionKeyCache(userName, deviceId, sessionKey)

      // Return user's access token payload
      const payload = await this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
        user,
        deviceId,
        undefined,
        clientType,
      )

      // 口令证明通过：清 identifier 维度的失败计数（否则旧失败会在窗口内继续命中）。
      // best-effort：清零失败不应把一次已通过的口令证明变成 40103（计数有 TTL 自然回收）。
      try {
        // 只清本 IP 的硬拒绝计数 + 全局观察计数；其他 IP 的攻击锁保持
        await this.loginAttemptGuard.clearIdentifierFailures(userName, ip)
      } catch (error) {
        this.logger.warn(
          `OPAQUE login clear identifier failures failed, userName: ${digestLogIdentifier(userName)}, error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }

      return payload
    } catch (error: any) {
      // 入口业务拒绝原样抛出（40137 / 40122），不降级成凭据错误 40103。
      if (
        error instanceof WalnutAdminExceptionClientNotAllowed ||
        error instanceof WalnutAdminExceptionIdentityRealmConflict
      ) {
        throw error
      }

      // userName 只留摘要：失败路径是猜测最热路径，不能把登录标识写进生产日志
      this.logger.error(
        `OPAQUE login finish failed, userName: ${digestLogIdentifier(userName)}, error: ${error}`,
      )

      const invalid = new WalnutAdminExceptionInvalidCredential()
      // 只有 server 的凭据校验失败才计入 identifier 锁定；解码/类型/缓存/发 token 失败不计
      if (isCredentialValidationFailure(error)) {
        markIdentifierLockFailure(invalid)
      }
      throw invalid
    }
    // server login state 已在入口 GETDEL 原子消费（失败路径同样已消费，无需 finally 再删）。
  }
}
