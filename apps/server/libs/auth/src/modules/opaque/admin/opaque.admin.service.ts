import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { SysUserIdentityRepositoryService, SysUserRepositoryService } from '@walnut-server/identity'
import { AuthSignoutService } from '../../signout/signout.service'
import { AuthOpaqueCoreService } from '../core/opaque.core.service'

/**
 * 管理端改密 DTO 的服务侧形状。
 *
 * 批 8：wire DTO（`opaque.dto.ts`）依赖 app 的 `SysUserDTOSafe`（swagger schema 注册
 * 顺序留 app），随 controller 留在 app；服务只消费这两个字段，用结构类型解耦。
 */
interface IAuthOpaqueAdminChangePasswordStart {
  id: string
  start: string
}

interface IAuthOpaqueAdminChangePasswordFinish {
  id: string
  finish: string
}

/**
 * OPAQUE (Oblivious Pseudorandom Function) authentication service
 * Implements password-authenticated key exchange protocol that never exposes passwords to the server
 *
 * B7b 归一：signout 的 refresh 写腿迁 PG —— 双句柄（em + dbSession）收成单 em。
 */
@Injectable()
export class AuthOpaqueAdminService {
  constructor(
    private readonly authOpaqueCoreService: AuthOpaqueCoreService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userIdentityRepo: SysUserIdentityRepositoryService,
    private readonly signoutService: AuthSignoutService,
  ) {}

  async startChangePassword(dto: IAuthOpaqueAdminChangePasswordStart) {
    const user = await this.userRepo.findUserByUserId(dto.id)

    if (!user) {
      throw new WalnutAdminExceptionBadRequest()
    }

    return this.authOpaqueCoreService.startChangePassword(user.userName!, dto.start)
  }

  async finishChangePassword(dto: IAuthOpaqueAdminChangePasswordFinish, em: EntityManager) {
    const user = await this.userRepo.findUserByUserId(dto.id)

    if (!user) {
      throw new WalnutAdminExceptionBadRequest()
    }

    await this.authOpaqueCoreService.finishChangePassword(user.userName!, dto.finish, em)

    await this.signoutService.doSignout(
      user.id,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      em,
    )

    return true
  }

  async clearPassword(userId: string, em: EntityManager) {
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

    // P0-2：清密是「凭据面变更」——与改密同口径撤销全端会话（security-policy 内含
    // 授权版本 INCR + RT/会话/权限/MFA 缓存清理）。旧实现清密后旧 AT/RT 继续有效。
    await this.signoutService.doSignout(
      userId,
      { trigger: 'security-policy', revokeReason: 'updatePass' },
      em,
    )

    return true
  }
}
