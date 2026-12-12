import type { EntityManager } from 'typeorm'
import type { IAuthLoginAttemptGuard } from '../../../auth.ports'
import { Inject, Injectable } from '@nestjs/common'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { SysUserIdentityRepositoryService, SysUserRepositoryService } from '@walnut-server/identity'
import { DataScopeService } from '@walnut-server/system'
import { WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD } from '../../../auth.ports'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { AuthSignoutService } from '../../signout/signout.service'
import { AuthOpaqueCoreService } from '../core/opaque.core.service'

/**
 * 管理端改密 DTO 的服务侧形状。
 * wire DTO（`opaque.dto.ts`）依赖 app 的 `SysUserDTOSafe`（swagger schema 注册
 * 顺序留 app），服务只消费这两个字段，用结构类型解耦。
 */
interface IAuthOpaqueAdminChangePasswordStart {
  id: string
  start: string
}

interface IAuthOpaqueAdminChangePasswordFinish {
  id: string
  finish: string
  /** 2B：可选审计原因（≤ 200 字符），未提供走机器枚举 */
  reason?: string
}

/**
 * OPAQUE (Oblivious Pseudorandom Function) authentication service
 * Implements password-authenticated key exchange protocol that never exposes passwords to the server
 * signout 的 refresh 写腿迁 PG —— 双句柄（em + dbSession）收成单 em。
 */
@Injectable()
export class AuthOpaqueAdminService {
  constructor(
    private readonly authOpaqueCoreService: AuthOpaqueCoreService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userIdentityRepo: SysUserIdentityRepositoryService,
    private readonly signoutService: AuthSignoutService,
    private readonly dataScopeService: DataScopeService,
    private readonly authAuditService: AuthAuditService,
    @Inject(WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD)
    private readonly loginAttemptGuard: IAuthLoginAttemptGuard,
  ) {}

  async startChangePassword(dto: IAuthOpaqueAdminChangePasswordStart, actorUserId: string) {
    // 管理端按 id 操作用户必须先过部门天花板；start 走 system 通道
    // 读用户，若不做这一层判定，受限管理员可以探测/操作部门外账号。
    await this.dataScopeService.assertUserInScope(actorUserId, dto.id)

    const user = await this.userRepo.findUserByUserId(dto.id)

    if (!user) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 按 userId 定位（user 行已从 dto.id 读出）—— 与用户端改密同口径
    return this.authOpaqueCoreService.startChangePassword(user.id, dto.start)
  }

  async finishChangePassword(
    dto: IAuthOpaqueAdminChangePasswordFinish,
    em: EntityManager,
    actorUserId: string,
  ) {
    await this.dataScopeService.assertUserInScope(actorUserId, dto.id, em)

    const user = await this.userRepo.findUserByUserId(dto.id)

    if (!user) {
      throw new WalnutAdminExceptionBadRequest()
    }

    await this.authOpaqueCoreService.finishChangePassword(user.id, dto.finish, em)

    await this.signoutService.doSignout(
      user.id,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      em,
    )

    // 2B：成功路径审计（actor / target / reason / operation）。
    // 只记 id 与枚举原因，不记 OPAQUE 记录 / 口令 / secret。
    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
      outcome: 'success',
      actorId: actorUserId,
      targetUserId: user.id,
      reason: normalizeAdminSensitiveReason(dto.reason, 'admin-password-change'),
      meta: { operation: 'password-change' },
    })

    return true
  }

  async clearPassword(userId: string, em: EntityManager, actorUserId: string, reason?: string) {
    // 清密操作的是 RLS 豁免的 sys_user_identity，行级策略拦不住 —— 必须应用层收口。
    await this.dataScopeService.assertUserInScope(actorUserId, userId, em)

    const user = await this.userRepo.findUserByUserId(userId, em)

    // Delete password identity from user_identity table
    const identity = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
      userId,
      'password',
      'login',
      em,
    )
    if (identity) {
      await this.userIdentityRepo.deleteByUserIdTypeAndPurpose(userId, 'password', 'login', em)
    }

    // 清密是「凭据面变更」——与改密同口径撤销全端会话（security-policy 内含
    // 授权版本 INCR + RT/会话/权限/MFA 缓存清理）。旧实现清密后旧 AT/RT 继续有效。
    await this.signoutService.doSignout(
      userId,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      em,
    )

    this.authAuditService.emit({
      type: WalnutAdminAuthAuditEvent.ADMIN_SENSITIVE,
      outcome: 'success',
      actorId: actorUserId,
      targetUserId: userId,
      reason: normalizeAdminSensitiveReason(reason, 'admin-password-clear'),
      meta: { operation: 'password-clear' },
    })

    // 清密后旧口令的失败计数不再有意义；按目标用户登录名清零
    const userName = user?.userName
    if (userName !== null && userName !== undefined && userName !== '') {
      await this.loginAttemptGuard.clearIdentifierFailures(userName)
    }

    return true
  }
}

/** 审计原因归一：空白回落机器枚举，最长 200 字符（与 DTO 约束同口径） */
function normalizeAdminSensitiveReason(reason: string | undefined, fallback: string): string {
  const trimmed = reason?.trim()
  return trimmed === undefined || trimmed === '' ? fallback : trimmed.slice(0, 200)
}
